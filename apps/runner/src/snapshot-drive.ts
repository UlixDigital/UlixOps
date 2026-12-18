// Quick snapshots live only on Google Drive (A211). The hub keeps no copy on its own disk: the
// snapshot is built in memory, encrypted with the same ULXB stream as full backups, uploaded
// (resumable), then size + MD5 are checked against what Drive stored. Restore downloads and
// decrypts in memory. Nothing here touches the filesystem.
import { createHash } from "node:crypto";
import {
  BACKUP_KEY_REF,
  DRIVE_CLIENT_ID_REF,
  DRIVE_CLIENT_SECRET_REF,
  DRIVE_REFRESH_TOKEN_REF,
  snapshotLocationOf,
} from "@ulixops/shared";
import {
  BACKUP_CHUNK,
  BackupDecryptError,
  BackupDecryptor,
  BackupEncryptor,
} from "./backup-crypto";
import { DriveAuthError, DriveError, GoogleDrive } from "./drive";
import { type Vault, VaultError } from "./vault";

/** Never read more than this into memory when restoring (plugin/theme + optional DB dump). */
export const MAX_SNAPSHOT_BYTES = 400_000_000;

export interface SnapshotDriveDeps {
  /** The caller's own vault: refresh token and backup key are read from here only. */
  vault: Vault;
  /** Ulix's vault, for the shared Google OAuth client ID and secret (A226). */
  platformVault?: Vault;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface SnapshotDriveHandle {
  drive: GoogleDrive;
  key: string;
  /** Secret values to redact from any message. */
  secrets: string[];
}

export class SnapshotDriveUnavailable extends Error {}

async function secretOrNull(vault: Vault, name: string): Promise<string | null> {
  try {
    return (await vault.read(name)).trim();
  } catch (error) {
    if (error instanceof VaultError && error.kind === "not_found") return null;
    throw error;
  }
}

/** Connects to Drive and loads the backup key, or throws with a message fit for the UI. */
export async function openSnapshotDrive(deps: SnapshotDriveDeps): Promise<SnapshotDriveHandle> {
  const [clientId, clientSecret, refreshToken, key] = await Promise.all([
    secretOrNull(deps.platformVault ?? deps.vault, DRIVE_CLIENT_ID_REF),
    secretOrNull(deps.platformVault ?? deps.vault, DRIVE_CLIENT_SECRET_REF),
    secretOrNull(deps.vault, DRIVE_REFRESH_TOKEN_REF),
    secretOrNull(deps.vault, BACKUP_KEY_REF),
  ]);
  if (!clientId || !clientSecret || !refreshToken)
    throw new SnapshotDriveUnavailable(
      "Google Drive isn't connected, so no restore point can be saved. Connect it in Settings → Google Drive.",
    );
  if (!key || !/^[0-9a-fA-F]{64}$/.test(key))
    throw new SnapshotDriveUnavailable(
      "No backup encryption key. Add it in Settings → Credentials before taking snapshots.",
    );
  return {
    drive: new GoogleDrive({ clientId, clientSecret, refreshToken }, deps.fetchImpl, deps.sleep),
    key,
    secrets: [clientSecret, refreshToken, key],
  };
}

/** Drive-side failures as one message the UI can show; anything else is rethrown. */
export function driveFailureDetail(error: unknown): string | null {
  if (error instanceof SnapshotDriveUnavailable) return error.message;
  if (error instanceof DriveAuthError || error instanceof DriveError)
    return `Google Drive error: ${error.message}`;
  if (error instanceof BackupDecryptError) return error.message;
  return null;
}

/**
 * Encrypts `plain` and uploads it as `fileName` into the "Quick snapshots" folder, then checks
 * what Drive stored. On a mismatch the Drive file is deleted and an error is thrown, so a bad
 * upload never counts as a restore point.
 */
export async function uploadSnapshot(
  h: SnapshotDriveHandle,
  fileName: string,
  plain: Buffer,
): Promise<{ location: string; sizeBytes: number; sha256: string }> {
  const root = await h.drive.ensureFolder("UlixOps Backups", null, "root");
  const folder = await h.drive.ensureFolder("Quick snapshots", root, "quick-snapshots");
  const upload = await h.drive.startUpload(fileName, folder);
  const enc = new BackupEncryptor(h.key);
  for (let at = 0; at < plain.length; at += BACKUP_CHUNK)
    await upload.write(enc.push(plain.subarray(at, at + BACKUP_CHUNK)));
  await upload.write(enc.finish());
  const fileId = await upload.finish();
  const md5 = upload.md5.digest("hex");
  const stored = await h.drive.getFile(fileId);
  if (
    !stored ||
    stored.size !== upload.total ||
    (stored.md5Checksum && stored.md5Checksum !== md5)
  ) {
    await h.drive.deleteFile(fileId).catch(() => false);
    throw new DriveError(
      "Drive's copy of the snapshot didn't match what was sent; it was deleted.",
    );
  }
  return {
    location: snapshotLocationOf(fileId),
    sizeBytes: upload.total,
    sha256: createHash("sha256").update(plain).digest("hex"),
  };
}

/** Downloads and decrypts a snapshot into memory. Null when the file is gone from Drive. */
export async function downloadSnapshot(
  h: SnapshotDriveHandle,
  fileId: string,
): Promise<Buffer | null> {
  const info = await h.drive.getFile(fileId);
  if (!info) return null;
  if (info.size > MAX_SNAPSHOT_BYTES)
    throw new DriveError("The snapshot on Drive is larger than the hub restores in one go.");
  const dec = new BackupDecryptor(h.key);
  const out: Buffer[] = [];
  for await (const piece of h.drive.download(fileId)) out.push(dec.push(piece));
  out.push(dec.finish());
  return Buffer.concat(out);
}
