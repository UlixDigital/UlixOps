// The runner is the only component that talks to the vault (spec section 4).
import { type CredentialInfo, CredentialRef } from "@ulixops/shared";
import { z } from "zod";

/** A stored secret name: a credentialRef, plus room for the `ORG<id>__` company prefix. */
const VaultKey = z.string().regex(/^[A-Z][A-Z0-9_]{2,127}$/);

export interface Vault {
  /** The secret value (an SSH private key). Never log or return it. */
  read(name: string): Promise<string>;
  /** Names and dates only: values are never fetched for a listing. */
  list(): Promise<CredentialInfo[]>;
  create(name: string, value: string, comment: string): Promise<void>;
  /** Overwrites an existing secret's value (integration API keys, A133). */
  replace(name: string, value: string): Promise<void>;
  /** Removes a secret from the vault (SSH key rotation / cleanup). */
  delete(name: string): Promise<void>;
}

export class VaultError extends Error {
  constructor(
    message: string,
    readonly kind: "not_found" | "exists" | "unavailable",
  ) {
    super(message);
  }
}

export interface InfisicalConfig {
  url: string;
  clientId: string;
  clientSecret: string;
  projectId: string;
  environment: string;
  secretPath: string;
}

const Login = z.object({ accessToken: z.string(), expiresIn: z.number() });
const Secret = z.object({ secret: z.object({ secretValue: z.string() }) });
const Listing = z.object({
  secrets: z.array(
    z.object({ secretKey: z.string(), createdAt: z.string(), updatedAt: z.string() }),
  ),
});

/** Infisical via Universal Auth. Access tokens are short-lived (5 min) and kept in memory only. */
export class InfisicalVault implements Vault {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly config: InfisicalConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private async request(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
    const res = await this.fetchImpl(new URL(path, this.config.url), {
      ...init,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${await this.accessToken()}`,
        ...init.headers,
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401 && retry) {
      this.token = null;
      return this.request(path, init, false);
    }
    return res;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt - 30_000 > this.now()) return this.token.value;
    const res = await this.fetchImpl(
      new URL("/api/v1/auth/universal-auth/login", this.config.url),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: this.config.clientId,
          clientSecret: this.config.clientSecret,
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) throw new VaultError(`Vault sign-in failed (HTTP ${res.status})`, "unavailable");
    const login = Login.parse(await res.json());
    this.token = { value: login.accessToken, expiresAt: this.now() + login.expiresIn * 1000 };
    return login.accessToken;
  }

  private scope(extra: Record<string, string> = {}) {
    const { projectId, environment, secretPath } = this.config;
    return new URLSearchParams({ projectId, environment, secretPath, ...extra });
  }

  async read(name: string): Promise<string> {
    const ref = VaultKey.parse(name);
    const res = await this.request(
      `/api/v4/secrets/${ref}?${this.scope({ viewSecretValue: "true" })}`,
    );
    if (res.status === 404) throw new VaultError(`"${ref}" is not in the vault`, "not_found");
    if (!res.ok) throw new VaultError(`Vault read failed (HTTP ${res.status})`, "unavailable");
    return Secret.parse(await res.json()).secret.secretValue;
  }

  async list(): Promise<CredentialInfo[]> {
    const res = await this.request(`/api/v4/secrets?${this.scope({ viewSecretValue: "false" })}`);
    if (!res.ok) throw new VaultError(`Vault listing failed (HTTP ${res.status})`, "unavailable");
    return Listing.parse(await res.json())
      .secrets.filter((s) => VaultKey.safeParse(s.secretKey).success)
      .map((s) => ({
        name: s.secretKey,
        createdAt: new Date(s.createdAt).toISOString(),
        updatedAt: new Date(s.updatedAt).toISOString(),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async create(name: string, value: string, comment: string): Promise<void> {
    const ref = VaultKey.parse(name);
    const { projectId, environment, secretPath } = this.config;
    const res = await this.request(`/api/v4/secrets/${ref}`, {
      method: "POST",
      body: JSON.stringify({
        projectId,
        environment,
        secretPath,
        secretValue: value,
        secretComment: comment,
        type: "shared",
      }),
    });
    if (res.status === 400 || res.status === 409) {
      throw new VaultError(`"${ref}" already exists in the vault`, "exists");
    }
    if (!res.ok) throw new VaultError(`Vault write failed (HTTP ${res.status})`, "unavailable");
  }

  async replace(name: string, value: string): Promise<void> {
    const ref = VaultKey.parse(name);
    const { projectId, environment, secretPath } = this.config;
    const res = await this.request(`/api/v4/secrets/${ref}`, {
      method: "PATCH",
      body: JSON.stringify({ projectId, environment, secretPath, secretValue: value }),
    });
    if (res.status === 404) throw new VaultError(`"${ref}" is not in the vault`, "not_found");
    if (!res.ok) throw new VaultError(`Vault write failed (HTTP ${res.status})`, "unavailable");
  }

  async delete(name: string): Promise<void> {
    const ref = VaultKey.parse(name);
    const { projectId, environment, secretPath } = this.config;
    // Infisical v4 reads these from the JSON body. A query string is ignored and returns 400.
    const res = await this.request(`/api/v4/secrets/${ref}`, {
      method: "DELETE",
      body: JSON.stringify({ projectId, environment, secretPath, type: "shared" }),
    });
    if (res.status === 404) throw new VaultError(`"${ref}" is not in the vault`, "not_found");
    if (!res.ok) throw new VaultError(`Vault delete failed (HTTP ${res.status})`, "unavailable");
  }
}

/** In-memory vault for tests. */
export class MemoryVault implements Vault {
  readonly secrets = new Map<string, { value: string; at: string }>();

  async read(name: string): Promise<string> {
    const secret = this.secrets.get(name);
    if (!secret) throw new VaultError(`"${name}" is not in the vault`, "not_found");
    return secret.value;
  }

  async list(): Promise<CredentialInfo[]> {
    return [...this.secrets.entries()].map(([name, s]) => ({
      name,
      createdAt: s.at,
      updatedAt: s.at,
    }));
  }

  async create(name: string, value: string): Promise<void> {
    if (this.secrets.has(name))
      throw new VaultError(`"${name}" already exists in the vault`, "exists");
    this.secrets.set(name, { value, at: new Date().toISOString() });
  }

  async replace(name: string, value: string): Promise<void> {
    if (!this.secrets.has(name)) throw new VaultError(`"${name}" is not in the vault`, "not_found");
    this.secrets.set(name, { value, at: new Date().toISOString() });
  }

  async delete(name: string): Promise<void> {
    if (!this.secrets.has(name)) throw new VaultError(`"${name}" is not in the vault`, "not_found");
    this.secrets.delete(name);
  }
}

/** Prefix of every company-owned secret name (A199): `ORG<SCOPE>__<credentialRef>`. */
const SCOPED_NAME = /^ORG[A-Z0-9]{20,40}__/;

/**
 * A view of the vault limited to one company (A199). A company's secrets are stored as
 * `ORG<orgId>__<name>`, so whatever credentialRef a company enters, it can only read, list,
 * create or delete its own. Without a scope (Ulix Digital, the platform org) every company
 * secret is invisible and untouchable.
 */
export class ScopedVault implements Vault {
  private readonly prefix: string | null;

  constructor(
    private readonly inner: Vault,
    scope: string | undefined,
  ) {
    // "platform" and undefined (integration jobs with no target) are Ulix Digital's own vault.
    this.prefix = scope && scope !== "platform" ? `ORG${scope.toUpperCase()}__` : null;
  }

  private name(name: string): string {
    // The name a person or job gives is limited to 64 characters; the stored name (with the
    // company prefix) is longer, which VaultKey allows (A225).
    CredentialRef.parse(name);
    if (SCOPED_NAME.test(name)) throw new VaultError("secret not found", "not_found");
    return this.prefix ? this.prefix + name : name;
  }

  async read(name: string): Promise<string> {
    return this.inner.read(this.name(name));
  }

  async list(): Promise<CredentialInfo[]> {
    const all = await this.inner.list();
    if (!this.prefix) return all.filter((c) => !SCOPED_NAME.test(c.name));
    const prefix = this.prefix;
    return all
      .filter((c) => c.name.startsWith(prefix))
      .map((c) => ({ ...c, name: c.name.slice(prefix.length) }));
  }

  async create(name: string, value: string, comment: string): Promise<void> {
    return this.inner.create(this.name(name), value, comment);
  }

  async replace(name: string, value: string): Promise<void> {
    return this.inner.replace(this.name(name), value);
  }

  async delete(name: string): Promise<void> {
    return this.inner.delete(this.name(name));
  }
}
