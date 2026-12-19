// SPDX-License-Identifier: AGPL-3.0-only
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Field-level envelope encryption (spec §6.1 item 4).
 *
 * Each value gets a fresh 256-bit data key. The value is encrypted with AES-256-GCM under the data key,
 * and the data key is wrapped with AES-256-GCM under a key-encryption key (KEK) supplied by a
 * KeyProvider: a local KEK when self-hosting, or a cloud KMS adapter.
 *
 * Blob layout (v1):
 *   [0]      version = 1
 *   [1..2]   key id length (uint16 BE), then key id (utf8)
 *   then     wrap iv (12) | wrapped data key (32) | wrap tag (16) | iv (12) | tag (16) | ciphertext
 * The organization ID is bound as AAD so a ciphertext copied to another tenant will not decrypt.
 */

export interface KeyProvider {
  /** Identifier stored with each blob so keys can be rotated. */
  readonly currentKeyId: string;
  wrap(dataKey: Buffer, aad: Buffer): Promise<{ keyId: string; wrapped: Buffer }>;
  unwrap(keyId: string, wrapped: Buffer, aad: Buffer): Promise<Buffer>;
}

/** Local KEK provider. Keys are 32 bytes. `keys` maps key id → key; the newest id wraps new values. */
export class LocalKeyProvider implements KeyProvider {
  constructor(
    private readonly keys: Map<string, Buffer>,
    readonly currentKeyId: string,
  ) {
    for (const [id, k] of keys) if (k.length !== 32) throw new Error(`KEK ${id} must be 32 bytes`);
    if (!keys.has(currentKeyId)) throw new Error("current KEK id not present");
  }

  static fromBase64(b64: string, keyId = "local-1"): LocalKeyProvider {
    return new LocalKeyProvider(new Map([[keyId, Buffer.from(b64, "base64")]]), keyId);
  }

  async wrap(dataKey: Buffer, aad: Buffer) {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.keys.get(this.currentKeyId)!, iv);
    c.setAAD(aad);
    const ct = Buffer.concat([c.update(dataKey), c.final()]);
    return { keyId: this.currentKeyId, wrapped: Buffer.concat([iv, ct, c.getAuthTag()]) };
  }

  async unwrap(keyId: string, wrapped: Buffer, aad: Buffer) {
    const kek = this.keys.get(keyId);
    if (!kek) throw new Error(`Unknown KEK id ${keyId}`);
    const d = createDecipheriv("aes-256-gcm", kek, wrapped.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(aad);
    d.setAuthTag(wrapped.subarray(44, 60));
    return Buffer.concat([d.update(wrapped.subarray(12, 44)), d.final()]);
  }
}

const VERSION = 1;

export class FieldCipher {
  constructor(
    private readonly keys: KeyProvider,
    private readonly hmacKey: Buffer,
  ) {
    if (hmacKey.length < 32) throw new Error("HMAC key must be at least 32 bytes");
  }

  async encrypt(plaintext: string, orgId: string): Promise<Buffer> {
    const aad = Buffer.from(`org:${orgId}`);
    const dataKey = randomBytes(32);
    const { keyId, wrapped } = await this.keys.wrap(dataKey, aad);
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", dataKey, iv);
    c.setAAD(aad);
    const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
    const tag = c.getAuthTag();
    dataKey.fill(0);
    const kid = Buffer.from(keyId, "utf8");
    const header = Buffer.alloc(3);
    header.writeUInt8(VERSION, 0);
    header.writeUInt16BE(kid.length, 1);
    return Buffer.concat([header, kid, wrapped, iv, tag, ct]);
  }

  async decrypt(blob: Buffer, orgId: string): Promise<string> {
    if (blob.readUInt8(0) !== VERSION) throw new Error("Unsupported ciphertext version");
    const kidLen = blob.readUInt16BE(1);
    let o = 3;
    const keyId = blob.subarray(o, o + kidLen).toString("utf8");
    o += kidLen;
    const wrapped = blob.subarray(o, o + 60);
    o += 60;
    const iv = blob.subarray(o, o + 12);
    o += 12;
    const tag = blob.subarray(o, o + 16);
    o += 16;
    const aad = Buffer.from(`org:${orgId}`);
    const dataKey = await this.keys.unwrap(keyId, wrapped, aad);
    const d = createDecipheriv("aes-256-gcm", dataKey, iv, { authTagLength: 16 });
    d.setAAD(aad);
    d.setAuthTag(tag);
    const pt = Buffer.concat([d.update(blob.subarray(o)), d.final()]).toString("utf8");
    dataKey.fill(0);
    return pt;
  }

  /**
   * Keyed blind index for equality search and duplicate detection without decrypting.
   * Scoped per organization so the same SSN in two tenants doesn't produce a linkable value.
   */
  blindIndex(value: string, orgId: string): Buffer {
    return createHmac("sha256", this.hmacKey)
      .update(`${orgId}:${normalizeTaxId(value)}`)
      .digest();
  }

  /**
   * Keyed fingerprint of a bank account, per organization, kept after the account number itself is
   * erased so a later confirmation can tell whether the account changed. Domain-separated from the
   * tax ID index.
   */
  bankFingerprint(routing: string, account: string, orgId: string): Buffer {
    return createHmac("sha256", this.hmacKey)
      .update(`bank:${orgId}:${routing}:${account.replace(/\D/g, "")}`)
      .digest();
  }

  blindIndexEquals(a: Buffer, b: Buffer): boolean {
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

/** Digits only: "123-45-6789" and "123456789" index the same. */
export function normalizeTaxId(value: string): string {
  return value.replace(/\D/g, "");
}

/** Validate a US SSN/EIN/ITIN shape (9 digits). */
export function isValidTaxId(value: string): boolean {
  const d = normalizeTaxId(value);
  return d.length === 9 && !/^0{9}$/.test(d);
}

export function last4(value: string): string {
  return normalizeTaxId(value).slice(-4);
}

export function maskTaxId(lastFour: string | null): string | null {
  return lastFour ? `***-**-${lastFour}` : null;
}
