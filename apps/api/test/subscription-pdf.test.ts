// SPDX-License-Identifier: AGPL-3.0-only
/** SUB-01: subscription agreement PDFs rendered from the signed canonical content. */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractText, getDocumentProxy } from "unpdf";
import { withTenant } from "@os/db";
import { processSubscriptionPdf } from "../src/routes/subscriptionPdfs";
import {
  type Client,
  type TestEnv,
  buildTestApp,
  fundAndOffering,
  gpWithMfa,
  inviteLp,
  uniq,
} from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await buildTestApp();
});
afterAll(async () => env?.close());

const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

/** The bytes behind a memory:// signed URL. */
function fetchSigned(url: string): Uint8Array {
  const key = url.replace(/^memory:\/\/get\//, "").split("?")[0]!;
  const obj = env.store.objects.get(key);
  if (!obj) throw new Error(`no object for ${url}`);
  return obj.body;
}

async function pdfText(bytes: Uint8Array): Promise<string> {
  return (await extractText(new Uint8Array(bytes), { mergePages: true })).text;
}

async function attachedJson(bytes: Uint8Array): Promise<string> {
  const doc = await getDocumentProxy(new Uint8Array(bytes));
  const files = await doc.getAttachments();
  expect([...(files?.keys() ?? [])]).toEqual(["subscription.json"]);
  const content = await doc.getAttachmentContent("subscription.json");
  return Buffer.from(content!).toString("utf8");
}

/** A GP, an LP with an entity, and the LP's subscription with answers filled in (not yet submitted). */
async function submittedSubscription() {
  const gp = await gpWithMfa(env.app);
  const { cls, offering } = await fundAndOffering(gp.c);
  const { contact } = await gp.c.ok(
    "POST",
    "/v1/contacts",
    { firstName: "Sam", lastName: "Saver", email: `${uniq("sam")}@example.test` },
    201,
  );
  const { entity } = await gp.c.ok(
    "POST",
    "/v1/entities",
    { type: "individual", legalName: "Sam Saver Trust", contactId: contact.id },
    201,
  );
  await gp.c.ok("POST", `/v1/offerings/${offering.id}/access`, { contactId: contact.id }, 201);
  const lp = await inviteLp(env.app, gp.c, contact.id, contact.email);
  const soft = await lp.ok(
    "POST",
    `/v1/lp/offerings/${offering.id}/soft-commit`,
    { amountCents: "10000000" },
    201,
  );
  const { subscriptionId } = await lp.ok(
    "POST",
    `/v1/lp/commitments/${soft.commitmentId}/subscribe`,
    { entityId: entity.id, classId: cls.id },
    201,
  );
  await lp.ok("PATCH", `/v1/lp/subscriptions/${subscriptionId}`, {
    answers: { residence: "TX", investmentExperience: "Ten years of multifamily syndications" },
    accreditationMethod: "self_cert",
    reps: { accredited: true, notThirdPartyFinanced: true },
  });
  return { gp, lp, offering, entity, contact, subscriptionId };
}

async function sign(lp: Client, subscriptionId: string) {
  const submitted = await lp.ok("POST", `/v1/lp/subscriptions/${subscriptionId}/submit`);
  await lp.ok("POST", `/v1/lp/subscriptions/${subscriptionId}/sign`, {
    consent: true,
    signerName: "Sam Q. Saver",
    documentSha256: submitted.documentSha256,
  });
  return submitted as { documentSha256: string; document: string };
}

async function pdfRows(orgId: string, subscriptionId: string) {
  return withTenant(
    env.sql,
    { orgId, userId: null },
    (tx) =>
      tx<{ id: string; stage: string; status: string; document_id: string | null; voided_at: Date | null }[]>`
      SELECT id, stage, status, document_id, voided_at FROM subscription_pdfs WHERE subscription_id = ${subscriptionId} ORDER BY created_at`,
  );
}

describe("subscription PDFs", () => {
  it("previews before signing, renders after signing and countersigning, and stays verifiable", async () => {
    const { gp, lp, entity, subscriptionId } = await submittedSubscription();

    // Preview before signing: a real PDF, marked as unsigned; not stored.
    const before = env.store.objects.size;
    const prev = await lp.call("GET", `/v1/lp/subscriptions/${subscriptionId}/preview.pdf`);
    expect(prev.statusCode).toBe(200);
    expect(prev.headers["content-type"]).toBe("application/pdf");
    const prevText = await pdfText(prev.rawPayload);
    expect(prevText).toContain("Preview: not signed");
    expect(prevText).toContain("PREVIEW, NOT SIGNED");
    expect(prevText).toContain("Sam Saver Trust");
    expect(env.store.objects.size).toBe(before);
    // No signed PDF yet.
    expect((await lp.call("POST", `/v1/lp/subscriptions/${subscriptionId}/pdf/download`)).statusCode).toBe(
      409,
    );

    const submitted = await sign(lp, subscriptionId);
    // Signing queues the PDF; it does not render inside the signing request.
    let rows = await pdfRows(gp.orgId, subscriptionId);
    expect(rows.map((r) => [r.stage, r.status])).toEqual([["signed", "queued"]]);
    // The preview is only for unsigned subscriptions.
    expect((await lp.call("GET", `/v1/lp/subscriptions/${subscriptionId}/preview.pdf`)).statusCode).toBe(409);

    // The worker renders it and files it as a document the LP can see in their vault.
    await processSubscriptionPdf({ sql: env.sql, store: env.store }, gp.orgId, rows[0]!.id);
    rows = await pdfRows(gp.orgId, subscriptionId);
    expect(rows[0]).toMatchObject({ status: "done" });
    const signedDocId = rows[0]!.document_id!;
    const vault = await lp.ok("GET", "/v1/lp/documents");
    const listed = vault.items.find((d: { id: string }) => d.id === signedDocId);
    expect(listed).toMatchObject({ category: "sub_doc", scope: "entity", scopeId: entity.id });

    // Download through the subscription and through the vault: same stored file, no re-render.
    const dl = await lp.ok("POST", `/v1/lp/subscriptions/${subscriptionId}/pdf/download`);
    expect(dl.documentId).toBe(signedDocId);
    const vaultDl = await lp.ok("POST", `/v1/lp/documents/${signedDocId}/download`);
    const signedPdf = fetchSigned(dl.url);
    expect(fetchSigned(vaultDl.url)).toEqual(signedPdf);
    expect(Buffer.from(signedPdf.subarray(0, 5)).toString("latin1")).toBe("%PDF-");

    const text = await pdfText(signedPdf);
    for (const s of [
      submitted.documentSha256,
      "Signed by subscriber",
      "Main St",
      `${gp.slug} Capital`,
      "Sam Saver Trust",
      "Individual",
      "Class A",
      "$100,000.00",
      "Residence",
      "TX",
      "Ten years of multifamily syndications",
      "Self-certification",
      "The subscriber is an accredited investor.",
      "I agree to use electronic records and signatures",
      "/s/ Sam Q. Saver",
      "127.0.0.1",
      "lightMyRequest",
      "Pending countersignature",
      "DRAFT TEMPLATE",
      "sub-doc-v0-draft",
      "Verified",
    ])
      expect(text, s).toContain(s);

    // The embedded canonical content is exactly what was signed: its SHA-256 is the stored hash.
    const json = await attachedJson(signedPdf);
    expect(json).toBe(submitted.document);
    expect(sha256(json)).toBe(submitted.documentSha256);

    // Countersign; the GP download renders the countersigned version on the spot (worker not run).
    await gp.c.ok("POST", `/v1/subscriptions/${subscriptionId}/transition`, { to: "countersigned" });
    const gpDl = await gp.c.ok("POST", `/v1/subscriptions/${subscriptionId}/pdf/download`);
    expect(gpDl.documentId).not.toBe(signedDocId);
    const counterText = await pdfText(fetchSigned(gpDl.url));
    expect(counterText).toContain("Signed and countersigned");
    expect(counterText).toContain(`/s/ ${gp.slug}`); // the GP's display name
    expect(counterText).toContain("/s/ Sam Q. Saver");
    expect(counterText).toContain(submitted.documentSha256);
    expect(sha256(await attachedJson(fetchSigned(gpDl.url)))).toBe(submitted.documentSha256);

    // Viewing again reuses the stored file.
    const objects = env.store.objects.size;
    const again = await gp.c.ok("POST", `/v1/subscriptions/${subscriptionId}/pdf/download`);
    expect(again.documentId).toBe(gpDl.documentId);
    expect(env.store.objects.size).toBe(objects);
    rows = await pdfRows(gp.orgId, subscriptionId);
    expect(rows.map((r) => [r.stage, r.status])).toEqual([
      ["signed", "done"],
      ["countersigned", "done"],
    ]);

    // The countersigned PDF supersedes the signed one in the LP vault; the LP gets the new one.
    const vault2 = await lp.ok("GET", "/v1/lp/documents");
    const ids = vault2.items.map((d: { id: string }) => d.id);
    expect(ids).toContain(gpDl.documentId);
    expect(ids).not.toContain(signedDocId);
    expect((await lp.ok("POST", `/v1/lp/subscriptions/${subscriptionId}/pdf/download`)).documentId).toBe(
      gpDl.documentId,
    );

    // The GP sees both in the document list, and downloads are audited like other documents.
    const gpDocs = await gp.c.ok("GET", "/v1/documents?category=sub_doc");
    expect(gpDocs.items.map((d: { id: string }) => d.id)).toEqual(
      expect.arrayContaining([signedDocId, gpDl.documentId]),
    );
    const audits = await withTenant(
      env.sql,
      { orgId: gp.orgId, userId: null },
      (tx) => tx<{ actor_user_id: string; field_diffs_json: Record<string, unknown> }[]>`
        SELECT actor_user_id, field_diffs_json FROM audit_log
        WHERE action = 'read_sensitive' AND object_type = 'document' AND object_id = ${gpDl.documentId} ORDER BY at`,
    );
    expect(audits.map((a) => a.field_diffs_json)).toEqual([
      { download: true, subscriptionId, generated: true },
      { download: true, subscriptionId, generated: false },
      { download: true, by: "lp", subscriptionId, generated: false },
    ]);
    expect(audits[0]!.actor_user_id).toBe(gp.userId);
  });

  it("only the parties can fetch it", async () => {
    const { gp, lp, offering, subscriptionId } = await submittedSubscription();
    await sign(lp, subscriptionId);
    const own = await lp.ok("POST", `/v1/lp/subscriptions/${subscriptionId}/pdf/download`);

    // Another investor in the same organization, with access to the same offering.
    const { contact: other } = await gp.c.ok(
      "POST",
      "/v1/contacts",
      { firstName: "Olive", lastName: "Other", email: `${uniq("olive")}@example.test` },
      201,
    );
    await gp.c.ok(
      "POST",
      "/v1/entities",
      { type: "individual", legalName: "Olive Other", contactId: other.id },
      201,
    );
    await gp.c.ok("POST", `/v1/offerings/${offering.id}/access`, { contactId: other.id }, 201);
    const otherLp = await inviteLp(env.app, gp.c, other.id, other.email);
    expect(
      (await otherLp.call("POST", `/v1/lp/subscriptions/${subscriptionId}/pdf/download`)).statusCode,
    ).toBe(404);
    expect((await otherLp.call("POST", `/v1/lp/documents/${own.documentId}/download`)).statusCode).toBe(404);
    expect((await otherLp.call("GET", `/v1/lp/subscriptions/${subscriptionId}/preview.pdf`)).statusCode).toBe(
      404,
    );
    expect(
      (await otherLp.ok("GET", "/v1/lp/documents")).items.map((d: { id: string }) => d.id),
    ).not.toContain(own.documentId);
    // LPs can't use the GP endpoint.
    expect((await lp.call("POST", `/v1/subscriptions/${subscriptionId}/pdf/download`)).statusCode).toBe(403);

    // A GP of another organization.
    const outsider = await gpWithMfa(env.app);
    expect(
      (await outsider.c.call("POST", `/v1/subscriptions/${subscriptionId}/pdf/download`)).statusCode,
    ).toBe(404);
    expect((await outsider.c.call("POST", `/v1/documents/${own.documentId}/download`)).statusCode).toBe(404);
  });

  it("reopening voids the PDFs and a new signature gets a new one", async () => {
    const { gp, lp, subscriptionId } = await submittedSubscription();
    await sign(lp, subscriptionId);
    const first = await lp.ok("POST", `/v1/lp/subscriptions/${subscriptionId}/pdf/download`);

    await gp.c.ok("POST", `/v1/subscriptions/${subscriptionId}/transition`, {
      to: "started",
      reason: "fix answers",
    });
    expect((await lp.call("POST", `/v1/lp/subscriptions/${subscriptionId}/pdf/download`)).statusCode).toBe(
      409,
    );
    expect((await lp.ok("GET", "/v1/lp/documents")).items.map((d: { id: string }) => d.id)).not.toContain(
      first.documentId,
    );
    const gpDoc = (await gp.c.ok("GET", "/v1/documents?category=sub_doc")).items.find(
      (d: { id: string }) => d.id === first.documentId,
    );
    expect(gpDoc.title).toMatch(/^VOID: /);

    await lp.ok("PATCH", `/v1/lp/subscriptions/${subscriptionId}`, { answers: { residence: "CA" } });
    const resigned = await sign(lp, subscriptionId);
    const second = await lp.ok("POST", `/v1/lp/subscriptions/${subscriptionId}/pdf/download`);
    expect(second.documentId).not.toBe(first.documentId);
    const text = await pdfText(fetchSigned(second.url));
    expect(text).toContain(resigned.documentSha256);
    expect(text).toContain("CA");
  });
});
