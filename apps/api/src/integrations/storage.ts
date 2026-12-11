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

/** Malware scanning hook (DOC-01 Sec). A ClamAV adapter is planned; the default flags files for review. */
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
