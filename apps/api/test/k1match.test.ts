// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { matchK1, nameSimilarity, type MatchEntity } from "../src/domain/k1match";

const key = Buffer.alloc(32, 7);
const bi = (t: string) => createHmac("sha256", key).update(t.replace(/\D/g, "")).digest();
const ent = (id: string, legalName: string, taxId: string | null): MatchEntity => ({
  id,
  legalName,
  taxIdHmac: taxId ? bi(taxId) : null,
  taxIdLast4: taxId ? taxId.replace(/\D/g, "").slice(-4) : null,
});

const entities = [
  ent("pat", "Pat Investor", "123-45-6789"),
  ent("pat-llc", "Pat Holdings LLC", "98-7654321"),
  ent("sam", "Samantha Saver", "222-33-4444"),
  ent("nontax", "Jordan Example", null),
];

const k1 = (partnerLine: string, idLine: string) =>
  `Schedule K-1 (Form 1065) 2025\nPart I Information About the Partnership\nA Partnership's EIN 11-2223333\nB Example Fund I LP\nPart II Information About the Partner\nE Partner's SSN or TIN ${idLine}\nF ${partnerLine}\n123 Main St`;

describe("K-1 matching (DOC-02)", () => {
  it("auto-matches on an exact tax ID", () => {
    const r = matchK1({ name: "k1-001.pdf", text: k1("Pat Investor", "123-45-6789") }, entities, bi);
    expect(r).toMatchObject({ status: "matched", entityId: "pat" });
    expect(r.candidates[0]).toMatchObject({ entityId: "pat", confidence: 1, reason: "tax_id" });
  });

  it("matches EIN formats and unformatted 9 digits", () => {
    expect(
      matchK1({ name: "x.pdf", text: k1("Pat Holdings LLC", "98-7654321") }, entities, bi).entityId,
    ).toBe("pat-llc");
    expect(matchK1({ name: "x.pdf", text: k1("Samantha Saver", "222334444") }, entities, bi).entityId).toBe(
      "sam",
    );
  });

  it("never auto-matches on name alone", () => {
    const r = matchK1({ name: "k1.pdf", text: k1("Jordan Example", "") }, entities, bi);
    expect(r.status).toBe("ambiguous");
    expect(r.entityId).toBeNull();
    expect(r.candidates[0]).toMatchObject({ entityId: "nontax", reason: "name" });
    expect(r.candidates[0]!.confidence).toBeLessThan(0.95);
  });

  it("masked SSN + name is a strong suggestion, still queued for review", () => {
    const r = matchK1({ name: "k1.pdf", text: k1("Samantha Saver", "XXX-XX-4444") }, entities, bi);
    expect(r.status).toBe("ambiguous");
    expect(r.candidates[0]).toMatchObject({ entityId: "sam", reason: "masked_tax_id+name" });
  });

  it("filename pattern as last resort", () => {
    const r = matchK1({ name: "2025_K1_Samantha_Saver.pdf", text: "scanned image, no text" }, entities, bi);
    expect(r.candidates[0]).toMatchObject({ entityId: "sam", reason: "filename" });
    expect(r.status).toBe("ambiguous");
  });

  it("two different tax IDs in one file is ambiguous", () => {
    const r = matchK1(
      { name: "x.pdf", text: `${k1("Pat Investor", "123-45-6789")}\nAlso 222-33-4444` },
      entities,
      bi,
    );
    expect(r.status).toBe("ambiguous");
  });

  it("nothing found → unmatched", () => {
    expect(matchK1({ name: "scan.pdf", text: "" }, entities, bi).status).toBe("unmatched");
  });

  it("the partnership's own EIN doesn't create a false match", () => {
    const r = matchK1({ name: "x.pdf", text: k1("Someone Else", "") }, entities, bi);
    expect(r.status).not.toBe("matched");
  });

  it("name similarity ignores entity suffixes and punctuation", () => {
    expect(nameSimilarity("Pat Holdings, LLC", "PAT HOLDINGS")).toBe(1);
    expect(nameSimilarity("Pat Investor", "Pat Holdings LLC")).toBeLessThan(0.6);
  });
});
