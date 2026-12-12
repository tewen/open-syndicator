// SPDX-License-Identifier: AGPL-3.0-only
/** DOC-01 vault and DOC-02 K-1 bulk match, end to end: zip → extract → match → review → publish → LP tax center. */
import { createHash } from "node:crypto";
import { zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TestEnv, buildTestApp, gpWithMfa, inviteLp, seedFund } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

/** Minimal single-page PDF with one text line per entry (Helvetica, valid xref). */
export function makePdf(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = `BT /F1 11 Tf 14 TL 50 740 Td ${lines.map((l) => `(${esc(l)}) Tj T*`).join(" ")} ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const k1Text = (name: string, tin: string) => [
  "Schedule K-1 (Form 1065) 2025",
  "Partner's Share of Income, Deductions, Credits",
  "A Partnership's employer identification number 11-2223333",
  `E Partner's identifying number ${tin}`,
  `F ${name}`,
];

describe("K-1 bulk upload", () => {
  it("rejects files that fail the malware scan: not stored, matched or resolvable", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund } = await seedFund(env, gp.c, [
      { name: "carol", amountCents: "10000000", fundedCents: "10000000", date: "2025-01-01" },
    ]);
    const zip = zipSync({
      "carol.pdf": makePdf(k1Text("carol LP", "")),
      "disguised.pdf": new TextEncoder().encode("MZ not really a pdf"),
    });
    const { batchId, uploadUrl } = await gp.c.ok(
      "POST",
      "/v1/k1-batches",
      { fundId: fund.id, taxYear: 2025 },
      201,
    );
    await env.store.put(
      new URL(uploadUrl.replace("memory://put/", "http://x/")).pathname.slice(1),
      zip,
      "application/zip",
    );
    await gp.c.ok("POST", `/v1/k1-batches/${batchId}/process?inline=true`);
    const review = await gp.c.ok("GET", `/v1/k1-batches/${batchId}`);
    const rejected = review.skipped.find((i: { filename: string }) => i.filename === "disguised.pdf");
    expect(rejected).toMatchObject({ match_status: "rejected" });
    const res = await gp.c.call("POST", `/v1/k1-batches/${batchId}/items/${rejected.id}/resolve`, {
      entityId: null,
    });
    expect(res.statusCode).toBe(409);
  });

  it("auto-matches by tax ID, queues the rest, publishes, supersedes corrections, and isolates LPs", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund, positions } = await seedFund(env, gp.c, [
      { name: "alice", amountCents: "60000000", fundedCents: "60000000", date: "2025-01-01" },
      { name: "bob", amountCents: "40000000", fundedCents: "40000000", date: "2025-01-01" },
    ]);
    // Tax IDs on file (encrypted + blind index) for alice and bob.
    await gp.c.ok("PATCH", `/v1/entities/${positions.alice!.entityId}`, { taxId: "123-45-6789" });
    await gp.c.ok("PATCH", `/v1/entities/${positions.bob!.entityId}`, { taxId: "222-33-4444" });

    const zip = zipSync({
      "k1s/alice.pdf": makePdf(k1Text("alice LP", "123-45-6789")),
      "k1s/bob-masked.pdf": makePdf(k1Text("bob LP", "XXX-XX-4444")),
      "k1s/unknown.pdf": makePdf(k1Text("Nobody Known", "")),
      "k1s/readme.txt": new TextEncoder().encode("ignored"),
      "__MACOSX/k1s/._alice.pdf": new Uint8Array([0]),
    });
    const { batchId, uploadUrl } = await gp.c.ok(
      "POST",
      "/v1/k1-batches",
      { fundId: fund.id, taxYear: 2025 },
      201,
    );
    expect(uploadUrl).toMatch(/expires=300/);
    const key = new URL(uploadUrl.replace("memory://put/", "http://x/")).pathname.slice(1);
    await env.store.put(key, zip, "application/zip");

    await gp.c.ok("POST", `/v1/k1-batches/${batchId}/process?inline=true`);
    const review = await gp.c.ok("GET", `/v1/k1-batches/${batchId}`);
    expect(review.batch.status).toBe("review");
    expect(review.matched.map((i: { filename: string }) => i.filename)).toEqual(["alice.pdf"]);
    expect(review.ambiguous.map((i: { filename: string }) => i.filename)).toEqual(["bob-masked.pdf"]);
    expect(review.ambiguous[0].candidates[0]).toMatchObject({
      entityId: positions.bob!.entityId,
      reason: "masked_tax_id+name",
    });
    expect(review.ambiguous[0].candidates[0].legalName).toBe("bob LP");
    const batches = await gp.c.ok("GET", `/v1/k1-batches?fundId=${fund.id}`);
    expect(batches.items[0]).toMatchObject({ id: batchId, taxYear: 2025, status: "review" });
    expect(review.unmatched.map((i: { filename: string }) => i.filename)).toEqual(["unknown.pdf"]);

    // Resolve: confirm bob's suggestion, skip the unknown file.
    await gp.c.ok("POST", `/v1/k1-batches/${batchId}/items/${review.ambiguous[0].id}/resolve`, {
      entityId: positions.bob!.entityId,
    });
    await gp.c.ok("POST", `/v1/k1-batches/${batchId}/items/${review.unmatched[0].id}/resolve`, {
      entityId: null,
    });
    expect(await gp.c.ok("POST", `/v1/k1-batches/${batchId}/publish`)).toEqual({
      published: 2,
      superseded: 0,
    });

    // Extracted text is never persisted.
    const [cols] =
      await env.sql`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'k1_batch_items' AND column_name ILIKE '%text%'`;
    expect(cols!.n).toBe(0);

    const alice = await inviteLp(env.app, gp.c, positions.alice!.contactId, positions.alice!.email);
    const docs = await alice.ok("GET", "/v1/lp/documents");
    expect(docs.items).toHaveLength(1);
    expect(Object.keys(docs.taxCenter)).toEqual(["2025"]);
    const aliceDocId = docs.items[0].id;
    const dl = await alice.ok("POST", `/v1/lp/documents/${aliceDocId}/download`);
    expect(dl.url).toMatch(/expires=300/);

    // Bob's K-1 is invisible to Alice (404, not 403).
    const bob = await inviteLp(env.app, gp.c, positions.bob!.contactId, positions.bob!.email);
    const bobDoc = (await bob.ok("GET", "/v1/lp/documents")).items[0].id;
    expect((await alice.call("POST", `/v1/lp/documents/${bobDoc}/download`)).statusCode).toBe(404);

    // Corrected K-1 for Alice supersedes the original.
    const zip2 = zipSync({ "alice-corrected.pdf": makePdf(k1Text("alice LP", "123456789")) });
    const b2 = await gp.c.ok("POST", "/v1/k1-batches", { fundId: fund.id, taxYear: 2025 }, 201);
    await env.store.put(
      new URL(b2.uploadUrl.replace("memory://put/", "http://x/")).pathname.slice(1),
      zip2,
      "application/zip",
    );
    await gp.c.ok("POST", `/v1/k1-batches/${b2.batchId}/process?inline=true`);
    expect(await gp.c.ok("POST", `/v1/k1-batches/${b2.batchId}/publish`)).toEqual({
      published: 1,
      superseded: 1,
    });
    const after = await alice.ok("GET", "/v1/lp/documents");
    expect(after.items).toHaveLength(1);
    expect(after.items[0].id).not.toBe(aliceDocId);
    expect((await alice.call("POST", `/v1/lp/documents/${aliceDocId}/download`)).statusCode).toBe(404);

    // Notifications queued for the corrected document, with no content beyond a link reference.
    const [n] = await env.sql.begin(async (tx) => {
      await tx`SELECT set_config('app.org_id', ${gp.orgId}, true)`;
      return tx`SELECT count(*)::int AS n FROM email_outbox WHERE template = 'tax_document_corrected'`;
    });
    expect(n!.n).toBe(1);
  });
});

describe("document vault", () => {
  it("verifies the upload hash, scans, publishes, and audits every download", async () => {
    const gp = await gpWithMfa(env.app);
    const { fund } = await seedFund(env, gp.c, [
      { name: "x", amountCents: "1000000", fundedCents: "1000000", date: "2025-01-01" },
    ]);
    const pdf = makePdf(["Quarterly report Q4"]);
    const sha256 = createHash("sha256").update(pdf).digest("hex");
    const up = await gp.c.ok(
      "POST",
      "/v1/documents/upload-url",
      {
        scope: "fund",
        scopeId: fund.id,
        category: "report",
        title: "Q4 report",
        contentType: "application/pdf",
        sizeBytes: pdf.length,
        sha256,
      },
      201,
    );
    expect((await gp.c.call("POST", `/v1/documents/${up.documentId}/complete`)).statusCode).toBe(400); // not uploaded yet
    await env.store.put(
      new URL(up.uploadUrl.replace("memory://put/", "http://x/")).pathname.slice(1),
      pdf,
      "application/pdf",
    );
    expect(await gp.c.ok("POST", `/v1/documents/${up.documentId}/complete`)).toEqual({ scanStatus: "clean" });
    const pub = await gp.c.ok("POST", `/v1/documents/${up.documentId}/publish`, { notify: true });
    expect(pub.notified).toBe(1);

    await gp.c.ok("POST", `/v1/documents/${up.documentId}/download`);
    const audit = await gp.c.ok("GET", `/v1/audit?objectType=document&objectId=${up.documentId}`);
    expect(audit.items.some((a: { action: string }) => a.action === "read_sensitive")).toBe(true);

    // A non-PDF fails the scan and can't be published.
    const bad = new TextEncoder().encode("MZ not a pdf");
    const up2 = await gp.c.ok(
      "POST",
      "/v1/documents/upload-url",
      {
        scope: "org",
        category: "other",
        title: "bad",
        contentType: "application/pdf",
        sizeBytes: bad.length,
        sha256: createHash("sha256").update(bad).digest("hex"),
      },
      201,
    );
    await env.store.put(
      new URL(up2.uploadUrl.replace("memory://put/", "http://x/")).pathname.slice(1),
      bad,
      "application/pdf",
    );
    expect(await gp.c.ok("POST", `/v1/documents/${up2.documentId}/complete`)).toEqual({
      scanStatus: "infected",
    });
    expect((await gp.c.call("POST", `/v1/documents/${up2.documentId}/publish`, {})).statusCode).toBe(409);
  });
});
