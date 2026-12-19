// SPDX-License-Identifier: AGPL-3.0-only
import type { Tx } from "@os/db";

/**
 * Queue and void subscription PDFs inside the signing transaction. Rendering happens later (worker,
 * or the first download), so signing never waits on PDF rendering or object storage.
 */

export type SubscriptionPdfStageRow = "signed" | "countersigned";

/**
 * Queue a PDF for a signing stage. `content` is the canonical JSON the signature binds to; for the
 * countersigned stage it defaults to the content captured when the investor signed.
 */
export async function queueSubscriptionPdf(
  tx: Tx,
  organizationId: string,
  subscriptionId: string,
  stage: SubscriptionPdfStageRow,
  contentSha256: Buffer,
  content: string | null,
): Promise<void> {
  await tx`
    INSERT INTO subscription_pdfs (organization_id, subscription_id, stage, content, content_sha256)
    VALUES (${organizationId}, ${subscriptionId}, ${stage},
            COALESCE(${content}::text, (SELECT content FROM subscription_pdfs
                                        WHERE subscription_id = ${subscriptionId} AND stage = 'signed' AND voided_at IS NULL)),
            ${contentSha256})
    ON CONFLICT (subscription_id, stage) WHERE voided_at IS NULL DO NOTHING`;
}

/** Reopening voids the signatures, so their PDFs are withdrawn from the LP vault and marked void. */
export async function voidSubscriptionPdfs(tx: Tx, subscriptionId: string): Promise<void> {
  const rows = await tx<{ document_id: string | null }[]>`
    UPDATE subscription_pdfs SET voided_at = now()
    WHERE subscription_id = ${subscriptionId} AND voided_at IS NULL RETURNING document_id`;
  const ids = rows.map((r) => r.document_id).filter((x): x is string => x !== null);
  if (ids.length)
    await tx`UPDATE documents SET published_at = NULL, title = 'VOID: ' || title
             WHERE id = ANY(${ids}::uuid[]) AND title NOT LIKE 'VOID: %'`;
}
