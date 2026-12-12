// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { base32Encode, hotp, totp, verifyTotp } from "../src/auth/totp";
import { FieldCipher, LocalKeyProvider, normalizeTaxId } from "../src/crypto/fieldEncryption";
import { lockoutSeconds } from "../src/auth/password";
import { maskDiffs } from "../src/lib/audit";
import { fboTitling } from "../src/routes/crm";

describe("TOTP (RFC 6238 / RFC 4226 vectors)", () => {
  const secret = Buffer.from("12345678901234567890");
  it("HOTP RFC 4226 appendix D", () => {
    expect([0n, 1n, 2n, 9n].map((c) => hotp(secret, c))).toEqual(["755224", "287082", "359152", "520489"]);
  });
  it("TOTP RFC 6238 SHA-1 vectors (8 digits)", () => {
    const b32 = base32Encode(secret);
    expect(totp(b32, 59_000, 30, 8)).toBe("94287082");
    expect(totp(b32, 1111111109_000, 30, 8)).toBe("07081804");
    expect(totp(b32, 20000000000_000, 30, 8)).toBe("65353130");
  });
  it("verifies within ±1 step and rejects others", () => {
    const b32 = base32Encode(secret);
    const now = 1_700_000_000_000;
    expect(verifyTotp(b32, totp(b32, now - 30_000), now)).not.toBeNull();
    expect(verifyTotp(b32, totp(b32, now - 90_000), now)).toBeNull();
    expect(verifyTotp(b32, "abc123", now)).toBeNull();
  });
});

describe("field encryption", () => {
  const cipher = new FieldCipher(
    LocalKeyProvider.fromBase64(randomBytes(32).toString("base64")),
    randomBytes(32),
  );
  it("round-trips and binds to the organization", async () => {
    const blob = await cipher.encrypt("123-45-6789", "org-a");
    expect(blob.includes(Buffer.from("6789"))).toBe(false);
    expect(await cipher.decrypt(blob, "org-a")).toBe("123-45-6789");
    await expect(cipher.decrypt(blob, "org-b")).rejects.toThrow();
  });
  it("detects tampering", async () => {
    const blob = await cipher.encrypt("123456789", "org-a");
    blob[blob.length - 1]! ^= 1;
    await expect(cipher.decrypt(blob, "org-a")).rejects.toThrow();
  });
  it("blind index ignores formatting and differs per org", () => {
    expect(cipher.blindIndex("123-45-6789", "o")).toEqual(cipher.blindIndex("123456789", "o"));
    expect(cipher.blindIndex("123456789", "o1")).not.toEqual(cipher.blindIndex("123456789", "o2"));
    expect(normalizeTaxId("12-3456789")).toBe("123456789");
  });
});

describe("misc", () => {
  it("lockout backoff", () => {
    expect([4, 5, 6, 7, 20].map(lockoutSeconds)).toEqual([0, 60, 120, 240, 3600]);
  });
  it("audit masks sensitive values", () => {
    const m = maskDiffs({
      tax_id: { from: "1", to: "2" },
      routing_number: "x",
      first_name: { from: "A", to: "B" },
    });
    expect(m.tax_id).toEqual({ changed: true, value: "[masked]" });
    expect(m.routing_number).toEqual({ changed: true, value: "[masked]" });
    expect(m.first_name).toEqual({ from: "A", to: "B" });
  });
  it("FBO titling", () => {
    expect(fboTitling("Acme Trust Co", "Pat Investor", "12345")).toBe(
      "Acme Trust Co FBO Pat Investor IRA #12345",
    );
  });
});
