// Sealing secrets to the runner (A133). The API encrypts an API key the user typed with this
// public key, so the queue (Redis) only ever holds ciphertext. The private key lives in this
// process's memory only and is replaced on every restart.
import {
  createDecipheriv,
  createHash,
  generateKeyPairSync,
  type KeyObject,
  privateDecrypt,
  constants,
} from "node:crypto";
import type { SealKeyResult } from "@ulixops/shared";

export class StaleSealKeyError extends Error {}

/** RSA modulus in bytes (3072 bits). A plain RSA-OAEP block is exactly this long. */
export const SEAL_RSA_BYTES = 384;

export class SealKeys {
  private pair: { keyId: string; publicKey: string; privateKey: KeyObject } | null = null;

  private current() {
    if (!this.pair) {
      const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
      const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
      const der = publicKey.export({ type: "spki", format: "der" });
      const keyId = createHash("sha256").update(der).digest("hex").slice(0, 32);
      this.pair = { keyId, publicKey: pem, privateKey };
    }
    return this.pair;
  }

  publicKey(): SealKeyResult {
    const { keyId, publicKey } = this.current();
    return { keyId, publicKey };
  }

  /**
   * Decrypts ciphertext sealed to the current key. Short values (up to 318 bytes) are one
   * RSA-OAEP (SHA-256) block. Longer ones (a Jira config with its token, A231) are an envelope:
   * the RSA block holds a random AES-256 key, followed by a 12-byte IV, the AES-GCM ciphertext
   * and its 16-byte tag. The two are told apart by length.
   */
  open(keyId: string, ciphertextBase64: string): string {
    const pair = this.current();
    if (keyId !== pair.keyId) throw new StaleSealKeyError("The runner restarted; try again.");
    const data = Buffer.from(ciphertextBase64, "base64");
    const rsa = (block: Buffer) =>
      privateDecrypt(
        { key: pair.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
        block,
      );
    if (data.length === SEAL_RSA_BYTES) return rsa(data).toString("utf8");
    if (data.length < SEAL_RSA_BYTES + 12 + 16) throw new Error("Sealed value is too short");
    const key = rsa(data.subarray(0, SEAL_RSA_BYTES));
    const iv = data.subarray(SEAL_RSA_BYTES, SEAL_RSA_BYTES + 12);
    const tag = data.subarray(data.length - 16);
    const body = data.subarray(SEAL_RSA_BYTES + 12, data.length - 16);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  }
}
