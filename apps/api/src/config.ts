// SPDX-License-Identifier: AGPL-3.0-only
import { FieldCipher, LocalKeyProvider } from "./crypto/fieldEncryption";

export interface Config {
  databaseUrl: string;
  appOrigin: string;
  rpId: string;
  rpName: string;
  sessionSecret: Buffer;
  cipher: FieldCipher;
  secureCookies: boolean;
  /** GP sessions: 30-minute idle timeout, 12-hour absolute limit (spec §6.1 item 9). */
  gpIdleSeconds: number;
  lpIdleSeconds: number;
  absoluteSeconds: number;
  /** Login attempts per minute per account+IP (spec §6.1 item 10: 5/min). */
  loginRateLimit: number;
  /** Public form submissions per minute per IP (10/min). */
  publicRateLimit: number;
  /** Open self-service signup (POST /auth/signup). Off by default; the super admin creates organizations instead. */
  allowSignup: boolean;
  /** The server operator, who creates organizations at /admin. Null (either variable unset) turns it off. */
  superAdmin: { username: string; password: string } | null;
  /** ClamAV daemon for upload scanning. Null: uploads get only the PDF header check. */
  clamav: { host: string; port: number } | null;
  /** Private object storage (any S3-compatible service). Null in development uses the local disk store. */
  s3: {
    endpoint?: string;
    region?: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
  } | null;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
}

const MIN_SUPER_ADMIN_PASSWORD = 16;

/** Refuses to start on a half-configured or weak super admin rather than silently ignoring it. */
function loadSuperAdmin(env: NodeJS.ProcessEnv): Config["superAdmin"] {
  const username = env.SUPER_ADMIN_USERNAME;
  const password = env.SUPER_ADMIN_PASSWORD;
  if (!username && !password) return null;
  if (!username || !password)
    throw new Error("Set both SUPER_ADMIN_USERNAME and SUPER_ADMIN_PASSWORD, or neither");
  if (password.length < MIN_SUPER_ADMIN_PASSWORD)
    throw new Error(`SUPER_ADMIN_PASSWORD must be at least ${MIN_SUPER_ADMIN_PASSWORD} characters`);
  return { username, password };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const appOrigin = env.APP_ORIGIN ?? "http://localhost:3000";
  const sessionSecret = Buffer.from(required(env, "SESSION_SECRET"), "base64");
  if (sessionSecret.length < 32) throw new Error("SESSION_SECRET must be at least 32 bytes (base64)");
  return {
    databaseUrl: required(env, "DATABASE_URL"),
    appOrigin,
    rpId: env.WEBAUTHN_RP_ID ?? new URL(appOrigin).hostname,
    rpName: env.WEBAUTHN_RP_NAME ?? "Open Syndicator",
    sessionSecret,
    cipher: new FieldCipher(
      LocalKeyProvider.fromBase64(required(env, "KEK_BASE64")),
      Buffer.from(required(env, "HMAC_KEY_BASE64"), "base64"),
    ),
    secureCookies: appOrigin.startsWith("https://"),
    gpIdleSeconds: 30 * 60,
    lpIdleSeconds: 60 * 60,
    absoluteSeconds: 12 * 60 * 60,
    loginRateLimit: Number(env.LOGIN_RATE_LIMIT ?? 5),
    publicRateLimit: Number(env.PUBLIC_RATE_LIMIT ?? 10),
    allowSignup: env.ALLOW_SIGNUP === "true",
    superAdmin: loadSuperAdmin(env),
    clamav: env.CLAMAV_HOST ? { host: env.CLAMAV_HOST, port: Number(env.CLAMAV_PORT ?? 3310) } : null,
    s3:
      env.S3_BUCKET && env.S3_ACCESS_KEY && env.S3_SECRET_KEY
        ? {
            endpoint: env.S3_ENDPOINT || undefined,
            region: env.S3_REGION || undefined,
            bucket: env.S3_BUCKET,
            accessKeyId: env.S3_ACCESS_KEY,
            secretAccessKey: env.S3_SECRET_KEY,
          }
        : null,
  };
}
