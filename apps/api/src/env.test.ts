import { describe, expect, it } from "vitest";
import { loadCliEnv, loadEnv } from "./env";

const VALID = {
  DATABASE_URL: "postgresql://u:p@db:5432/ulixops",
  REDIS_URL: "redis://:p@redis:6379",
  SESSION_SECRET: "s".repeat(64),
  TOTP_ENCRYPTION_KEY: "ab".repeat(32),
};

describe("loadEnv", () => {
  it("applies defaults", () => {
    expect(loadEnv(VALID)).toMatchObject({
      NODE_ENV: "development",
      API_PORT: 4000,
      PUBLIC_URL: "http://localhost:3000",
      PLUGIN_STORE_DIR: "/data/plugins",
      SNAPSHOT_RETENTION_DAYS: 7,
    });
  });

  it("requires an absolute plugin store path", () => {
    for (const dir of ["relative/dir", "/data/../etc", "/data/plugins; id"]) {
      expect(() => loadEnv({ ...VALID, PLUGIN_STORE_DIR: dir })).toThrow(/PLUGIN_STORE_DIR/);
    }
  });

  it("rejects an invalid port", () => {
    expect(() => loadEnv({ ...VALID, API_PORT: "99999" })).toThrow(/API_PORT/);
  });

  it("requires the auth secrets and names them without echoing values", () => {
    const shortSecret = "too-short";
    expect(() => loadEnv({ ...VALID, SESSION_SECRET: shortSecret })).toThrow(/SESSION_SECRET/);
    expect(() => loadEnv({ ...VALID, SESSION_SECRET: shortSecret })).not.toThrow(shortSecret);
    expect(() => loadEnv({ ...VALID, TOTP_ENCRYPTION_KEY: "abc" })).toThrow(/TOTP_ENCRYPTION_KEY/);
  });

  it("lets the CLI run without Redis or the TOTP key", () => {
    const { DATABASE_URL, SESSION_SECRET } = VALID;
    expect(loadCliEnv({ DATABASE_URL, SESSION_SECRET }).DATABASE_URL).toBe(DATABASE_URL);
  });
});

describe("local-only switches (A197)", () => {
  it("defaults to 2FA on and schedulers on", () => {
    expect(loadEnv(VALID)).toMatchObject({ DEV_SKIP_2FA: false, SCHEDULERS_ENABLED: true });
  });

  it("allows skipping 2FA only in development on localhost", () => {
    expect(loadEnv({ ...VALID, DEV_SKIP_2FA: "true", API_HOST: "127.0.0.1" }).DEV_SKIP_2FA).toBe(
      true,
    );
    expect(
      loadEnv({
        ...VALID,
        DEV_SKIP_2FA: "true",
        API_HOST: "127.0.0.1",
        PUBLIC_URL: "http://127.0.0.1:3000",
      }).DEV_SKIP_2FA,
    ).toBe(true);
  });

  it("refuses DEV_SKIP_2FA in production or on a real hostname", () => {
    expect(() => loadEnv({ ...VALID, DEV_SKIP_2FA: "true", NODE_ENV: "production" })).toThrow(
      /DEV_SKIP_2FA/,
    );
    expect(() =>
      loadEnv({ ...VALID, DEV_SKIP_2FA: "true", PUBLIC_URL: "https://ulixops.ulixdigital.com" }),
    ).toThrow(/DEV_SKIP_2FA/);
    expect(() => loadEnv({ ...VALID, DEV_SKIP_2FA: "true", NODE_ENV: "test" })).toThrow(
      /DEV_SKIP_2FA/,
    );
  });

  it("refuses DEV_SKIP_2FA when the API listens on every interface", () => {
    expect(() => loadEnv({ ...VALID, DEV_SKIP_2FA: "true" })).toThrow(/DEV_SKIP_2FA/);
    expect(() => loadEnv({ ...VALID, DEV_SKIP_2FA: "true", API_HOST: "0.0.0.0" })).toThrow(
      /DEV_SKIP_2FA/,
    );
    expect(loadEnv(VALID).API_HOST).toBe("0.0.0.0");
  });

  it("only accepts true or false", () => {
    expect(() => loadEnv({ ...VALID, DEV_SKIP_2FA: "yes" })).toThrow(/DEV_SKIP_2FA/);
    expect(loadEnv({ ...VALID, SCHEDULERS_ENABLED: "false" }).SCHEDULERS_ENABLED).toBe(false);
  });
});
