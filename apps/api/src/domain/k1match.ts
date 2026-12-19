// SPDX-License-Identifier: AGPL-3.0-only
/**
 * K-1 auto-matching (DOC-02). Pure: callers pass extracted text and discard it afterwards.
 *
 * Order: exact tax ID (via HMAC blind index, never plaintext comparison against stored values),
 * then fuzzy name, then filename pattern. Only an exact tax ID that identifies exactly one entity
 * auto-matches (confidence 1.0 ≥ 0.95). Everything else goes to the review queue.
 */

export interface MatchEntity {
  id: string;
  legalName: string;
  taxIdHmac: Buffer | null;
  taxIdLast4: string | null;
}

export interface Candidate {
  entityId: string;
  confidence: number;
  reason: "tax_id" | "name" | "masked_tax_id+name" | "filename";
}

export interface MatchResult {
  status: "matched" | "ambiguous" | "unmatched";
  entityId: string | null;
  candidates: Candidate[];
}

export const AUTO_MATCH_THRESHOLD = 0.95;

const FULL_TAX_ID = /(?<!\d)(\d{3}-\d{2}-\d{4}|\d{2}-\d{7}|\d{9})(?!\d)/g;
const MASKED_TAX_ID = /(?:X|\*){3}-?(?:X|\*){2}-?(\d{4})(?!\d)/gi;
const STOP = new Set([
  "llc",
  "lp",
  "inc",
  "corp",
  "corporation",
  "trust",
  "the",
  "of",
  "and",
  "ltd",
  "co",
  "fbo",
  "ira",
]);

export function nameTokens(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

/** Dice coefficient over token sets: 1.0 means the same distinctive words. */
export function nameSimilarity(a: string, b: string): number {
  const ta = new Set(nameTokens(a));
  const tb = new Set(nameTokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return (2 * inter) / (ta.size + tb.size);
}

/** Best similarity of an entity name against any line of the document. */
function bestLineSimilarity(name: string, lines: string[]): number {
  let best = 0;
  const want = nameTokens(name);
  if (want.length === 0) return 0;
  for (const line of lines) {
    const toks = new Set(nameTokens(line));
    if (toks.size === 0) continue;
    // Containment: all name tokens on the line is a strong signal even if the line has more words.
    const contained = want.filter((t) => toks.has(t)).length / want.length;
    best = Math.max(
      best,
      Math.min(contained, 0.9 + 0.1 * nameSimilarity(name, line)),
      nameSimilarity(name, line),
    );
  }
  return best;
}

export function matchK1(
  file: { name: string; text: string },
  entities: readonly MatchEntity[],
  blindIndex: (taxId: string) => Buffer,
): MatchResult {
  const candidates = new Map<string, Candidate>();
  const add = (c: Candidate) => {
    const prev = candidates.get(c.entityId);
    if (!prev || prev.confidence < c.confidence) candidates.set(c.entityId, c);
  };

  // 1. Exact tax ID.
  const byHmac = new Map<string, MatchEntity[]>();
  for (const e of entities) {
    if (!e.taxIdHmac) continue;
    const k = e.taxIdHmac.toString("hex");
    byHmac.set(k, [...(byHmac.get(k) ?? []), e]);
  }
  const taxIdHits = new Set<string>();
  for (const m of file.text.matchAll(FULL_TAX_ID)) {
    for (const e of byHmac.get(blindIndex(m[1]!).toString("hex")) ?? []) {
      taxIdHits.add(e.id);
      add({ entityId: e.id, confidence: 1, reason: "tax_id" });
    }
  }

  // 2. Fuzzy name (boosted when a masked tax ID's last 4 also agrees).
  const lines = file.text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 400);
  const maskedLast4 = new Set([...file.text.matchAll(MASKED_TAX_ID)].map((m) => m[1]!));
  for (const e of entities) {
    const sim = bestLineSimilarity(e.legalName, lines);
    if (sim < 0.6) continue;
    if (e.taxIdLast4 && maskedLast4.has(e.taxIdLast4))
      add({ entityId: e.id, confidence: Math.min(0.94, 0.75 + sim * 0.2), reason: "masked_tax_id+name" });
    else add({ entityId: e.id, confidence: Math.min(0.9, sim * 0.85), reason: "name" });
  }

  // 3. Filename pattern, e.g. "2025_K1_Pat_Investor.pdf" or "...-6789.pdf".
  const base = file.name.replace(/\.[a-z0-9]+$/i, "").replace(/[_\-.]+/g, " ");
  // Standalone digit runs in the filename; a last-4 only counts when it is a whole run.
  const digitRuns = new Set(base.split(/\D+/).filter(Boolean));
  for (const e of entities) {
    const sim = nameSimilarity(e.legalName, base);
    const last4 = !!e.taxIdLast4 && digitRuns.has(e.taxIdLast4);
    if (sim >= 0.66 || (last4 && sim > 0))
      add({ entityId: e.id, confidence: Math.min(0.8, sim * 0.7 + (last4 ? 0.2 : 0)), reason: "filename" });
  }

  const sorted = [...candidates.values()].sort((a, b) => b.confidence - a.confidence);
  if (taxIdHits.size === 1) {
    const [only] = [...taxIdHits];
    return { status: "matched", entityId: only!, candidates: sorted };
  }
  if (taxIdHits.size > 1) return { status: "ambiguous", entityId: null, candidates: sorted };
  return {
    status: sorted.length ? "ambiguous" : "unmatched",
    entityId: null,
    candidates: sorted.slice(0, 5),
  };
}
