// SPDX-License-Identifier: AGPL-3.0-only
/** Parse only the header row of a CSV (RFC 4180 quoting), used to build the column mapping. */
export function csvHeader(text: string): string[] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(cell.trim());
      cell = "";
    } else if (c === "\n" || c === "\r") break;
    else cell += c;
  }
  out.push(cell.trim());
  return out.length === 1 && out[0] === "" ? [] : out;
}

/** Same normalization the API applies to headers ("First Name" -> "first_name"). */
export function normalizeHeader(h: string): string {
  return h
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Count data rows (non-empty lines after the header), respecting quoted newlines. */
export function csvRowCount(text: string): number {
  let rows = 0;
  let quoted = false;
  let content = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    if (!quoted && (c === "\n" || c === "\r")) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      if (content) rows++;
      content = false;
    } else if (c !== " " && c !== "\t") content = true;
  }
  if (content) rows++;
  return Math.max(0, rows - 1);
}
