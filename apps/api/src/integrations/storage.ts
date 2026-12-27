// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/**
 * Private object storage (DOC-01 Sec): buckets are private; clients get presigned URLs that expire
 * in 5 minutes or less. Uploads go directly to storage via presigned PUT (DOC-01 Perf).
 */
export const SIGNED_URL_MAX_SECONDS = 300;

export interface ObjectStore {
  presignPut(key: string, contentType: string, expiresSeconds?: number): Promise<string>;
  presignGet(key: string, filename: string, expiresSeconds?: number): Promise<string>;
  head(key: string): Promise<{ size: number } | null>;
  get(key: string): Promise<Uint8Array>;
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
}

function clamp(s?: number) {
  return Math.min(s ?? SIGNED_URL_MAX_SECONDS, SIGNED_URL_MAX_SECONDS);
}

export class S3ObjectStore implements ObjectStore {
  private readonly s3: S3Client;
  constructor(
    private readonly bucket: string,
    opts: { endpoint?: string; region?: string; accessKeyId: string; secretAccessKey: string },
  ) {
    this.s3 = new S3Client({
      region: opts.region ?? "us-east-1",
      ...(opts.endpoint ? { endpoint: opts.endpoint, forcePathStyle: true } : {}),
      credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
    });
  }

  presignPut(key: string, contentType: string, expiresSeconds?: number) {
    return getSignedUrl(
      this.s3,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType }),
      {
        expiresIn: clamp(expiresSeconds),
      },
    );
  }

  presignGet(key: string, filename: string, expiresSeconds?: number) {
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: `attachment; filename="${filename.replace(/["\r\n]/g, "")}"`,
        ResponseCacheControl: "no-store",
      }),
      { expiresIn: clamp(expiresSeconds) },
    );
  }

  async head(key: string) {
    try {
      const r = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: Number(r.ContentLength ?? 0) };
    } catch {
      return null;
    }
  }

  async get(key: string) {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return r.Body!.transformToByteArray();
  }

  async put(key: string, body: Uint8Array, contentType: string) {
    await this.s3.send(
      new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }),
    );
  }
}

/** In-memory store for tests and local experiments. Presigned URLs are fake `memory://` links. */
export class MemoryObjectStore implements ObjectStore {
  readonly objects = new Map<string, { body: Uint8Array; contentType: string }>();
  async presignPut(key: string, _ct: string, expiresSeconds?: number) {
    return `memory://put/${key}?expires=${clamp(expiresSeconds)}`;
  }
  async presignGet(key: string, _f: string, expiresSeconds?: number) {
    return `memory://get/${key}?expires=${clamp(expiresSeconds)}`;
  }
  async head(key: string) {
    const o = this.objects.get(key);
    return o ? { size: o.body.length } : null;
  }
  async get(key: string) {
    const o = this.objects.get(key);
    if (!o) throw new Error("not found");
    return o.body;
  }
  async put(key: string, body: Uint8Array, contentType: string) {
    this.objects.set(key, { body, contentType });
  }
}

/** Malware scanning hook (DOC-01 Sec). See `scanner.ts` for ClamAV and `createScanner`. */
export interface MalwareScanner {
  scan(body: Uint8Array): Promise<"clean" | "infected" | "error">;
}

/** Accepts PDFs whose header is valid and rejects everything else. Not a virus scanner. */
export class PdfOnlyScanner implements MalwareScanner {
  async scan(body: Uint8Array) {
    const head = Buffer.from(body.subarray(0, 5)).toString("latin1");
    return head === "%PDF-" ? ("clean" as const) : ("infected" as const);
  }
}

/**
 * Development store on local disk, shared by the API and worker processes. Its "presigned" URLs
 * point at dev-only API routes (`/dev-storage/...`) and carry an HMAC signature and expiry, so the
 * browser upload flow works exactly as with S3. Refuses to run in production.
 */
export class DiskObjectStore implements ObjectStore {
  constructor(
    readonly root: string,
    private readonly publicBase: string,
    private readonly signingKey: Buffer,
  ) {
    if (process.env.NODE_ENV === "production") throw new Error("DiskObjectStore is for development only");
  }

  static defaultRoot(): string {
    // Not `new URL(path, import.meta.url)`: Next.js resolves that at build time and fails when the
    // folder doesn't exist.
    const here = dirname(fileURLToPath(import.meta.url));
    return process.env.DEV_STORAGE_DIR ?? join(here, "../../../../.data/objects");
  }

  private path(key: string): string {
    if (!/^[A-Za-z0-9/_.-]+$/.test(key) || key.includes("..")) throw new Error("Invalid storage key");
    return join(this.root, key);
  }

  sign(op: "put" | "get", key: string, exp: number): string {
    return createHmac("sha256", this.signingKey).update(`${op}\n${key}\n${exp}`).digest("base64url");
  }

  verify(op: "put" | "get", key: string, exp: number, sig: string): boolean {
    if (!Number.isFinite(exp) || exp < Date.now() / 1000) return false;
    const want = Buffer.from(this.sign(op, key, exp));
    const got = Buffer.from(sig);
    return want.length === got.length && timingSafeEqual(want, got);
  }

  private url(op: "put" | "get", key: string, expiresSeconds?: number, extra = "") {
    const exp = Math.floor(Date.now() / 1000) + clamp(expiresSeconds);
    return `${this.publicBase}/dev-storage/${encodeURIComponent(key)}?op=${op}&exp=${exp}&sig=${this.sign(op, key, exp)}${extra}`;
  }

  async presignPut(key: string, _contentType: string, expiresSeconds?: number) {
    return this.url("put", key, expiresSeconds);
  }
  async presignGet(key: string, filename: string, expiresSeconds?: number) {
    return this.url("get", key, expiresSeconds, `&filename=${encodeURIComponent(filename)}`);
  }
  async head(key: string) {
    try {
      return { size: (await stat(this.path(key))).size };
    } catch {
      return null;
    }
  }
  async get(key: string) {
    return new Uint8Array(await readFile(this.path(key)));
  }
  async put(key: string, body: Uint8Array) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, body, { mode: 0o600 });
  }
}

/** S3 when configured; otherwise (development only) the shared local-disk store. */
export function createObjectStore(config: {
  s3: {
    endpoint?: string;
    region?: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
  } | null;
  appOrigin: string;
  sessionSecret: Buffer;
}): ObjectStore {
  if (config.s3) return new S3ObjectStore(config.s3.bucket, config.s3);
  if (process.env.NODE_ENV === "production") throw new Error("S3 storage must be configured in production");
  const key = createHmac("sha256", config.sessionSecret).update("dev-storage").digest();
  return new DiskObjectStore(DiskObjectStore.defaultRoot(), `${config.appOrigin}/api`, key);
}
