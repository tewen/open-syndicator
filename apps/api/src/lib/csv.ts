// SPDX-License-Identifier: AGPL-3.0-only
/** RFC 4180 CSV parsing: quoted fields, escaped quotes, embedded newlines, CRLF or LF, BOM. */
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = 0;
  let quoted = false;
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "") {
      quoted = true;
      i++;
    } else if (ch === ",") {
      row.push(field);
      field = "";
      i++;
    } else if (ch === "\r" || ch === "\n") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }
  if (quoted) throw new Error("Unterminated quoted field");
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // Drop fully blank lines.
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** Header names compare case- and punctuation-insensitively: "First Name" = "first_name". */
export const normalizeHeader = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");

/**
 * Turn rows into records keyed by canonical field. `mapping` maps a canonical field to the file's
 * header when they differ (DATA-01 column mapping).
 */
export function toRecords(
  rows: string[][],
  fields: readonly string[],
  mapping: Record<string, string> = {},
): { records: Record<string, string>[]; unknownHeaders: string[]; missing: string[] } {
  const [header, ...body] = rows;
  if (!header) return { records: [], unknownHeaders: [], missing: [...fields] };
  const idx = new Map(header.map((h, i) => [normalizeHeader(h), i]));
  const col = new Map<string, number>();
  for (const f of fields) {
    const i = idx.get(normalizeHeader(mapping[f] ?? f));
    if (i !== undefined) col.set(f, i);
  }
  const used = new Set(col.values());
  return {
    records: body.map((r) => Object.fromEntries([...col].map(([f, i]) => [f, (r[i] ?? "").trim()]))),
    unknownHeaders: header.filter((_, i) => !used.has(i)),
    missing: fields.filter((f) => !col.has(f)),
  };
}
