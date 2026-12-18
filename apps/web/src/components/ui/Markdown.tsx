// SPDX-License-Identifier: AGPL-3.0-only
import { Fragment, type ReactNode } from "react";

/**
 * Safe, minimal Markdown renderer. Produces React elements only: raw HTML in the source is shown
 * as text, never parsed, and links are limited to http(s), mailto and same-site paths.
 * Supports headings, paragraphs, lists, blockquotes, fenced code, rules, bold, italic, inline
 * code and links.
 */

const SAFE_URL = /^(https?:\/\/|mailto:|\/(?!\/))/i;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  // Order matters: code first so its contents are not formatted.
  const re =
    /(`[^`]+`)|(\*\*[^*]+\*\*|__[^_]+__)|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)|(\[[^\]]+\]\([^)\s]+\))|(\\[\\`*_[\]()#+\-.!])/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${keyPrefix}-${i++}`;
    const tok = m[0];
    if (m[1])
      out.push(
        <code key={k} className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[0.9em]">
          {tok.slice(1, -1)}
        </code>,
      );
    else if (m[2]) out.push(<strong key={k}>{renderInline(tok.slice(2, -2), k)}</strong>);
    else if (m[3]) out.push(<em key={k}>{renderInline(tok.slice(1, -1), k)}</em>);
    else if (m[4]) {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok)!;
      const href = lm[2] ?? "";
      const label = renderInline(lm[1] ?? "", k);
      out.push(
        SAFE_URL.test(href) ? (
          <a
            key={k}
            href={href}
            className="underline"
            rel="noopener noreferrer nofollow"
            target={href.startsWith("/") ? undefined : "_blank"}
          >
            {label}
          </a>
        ) : (
          <Fragment key={k}>{label}</Fragment>
        ),
      );
    } else if (m[5]) out.push(tok.slice(1));
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type Block =
  | { t: "h"; level: number; text: string }
  | { t: "p"; text: string }
  | { t: "ul" | "ol"; items: string[] }
  | { t: "quote"; text: string }
  | { t: "code"; text: string }
  | { t: "hr" };

function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }
    if (/^```/.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i] ?? "")) body.push(lines[i++] ?? "");
      i++;
      blocks.push({ t: "code", text: body.join("\n") });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push({ t: "h", level: (h[1] ?? "#").length, text: (h[2] ?? "").replace(/\s+#+\s*$/, "") });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ t: "hr" });
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i] ?? ""))
        body.push((lines[i++] ?? "").replace(/^>\s?/, ""));
      blocks.push({ t: "quote", text: body.join(" ") });
      continue;
    }
    const ul = /^\s*[-*+]\s+/;
    const ol = /^\s*\d+[.)]\s+/;
    if (ul.test(line) || ol.test(line)) {
      const re = ul.test(line) ? ul : ol;
      const items: string[] = [];
      while (i < lines.length && re.test(lines[i] ?? "")) {
        let item = (lines[i++] ?? "").replace(re, "");
        // Continuation lines (indented) belong to the item.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i] ?? "") && !re.test(lines[i] ?? ""))
          item += ` ${(lines[i++] ?? "").trim()}`;
        items.push(item);
      }
      blocks.push({ t: re === ul ? "ul" : "ol", items });
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i] ?? "") &&
      !/^(#{1,6}\s|```|>|\s*[-*+]\s|\s*\d+[.)]\s)/.test(lines[i] ?? "")
    )
      para.push((lines[i++] ?? "").trim());
    blocks.push({ t: "p", text: para.join(" ") });
  }
  return blocks;
}

const headingClass = [
  "",
  "text-xl font-semibold",
  "text-lg font-semibold",
  "text-base font-semibold",
  "text-base font-semibold",
  "text-sm font-semibold",
  "text-sm font-semibold",
];

export function Markdown({
  source,
  headingOffset = 1,
  className,
}: {
  source: string;
  headingOffset?: number;
  className?: string;
}) {
  const blocks = parseBlocks(source);
  return (
    <div className={`flex flex-col gap-3 leading-relaxed break-words ${className ?? ""}`}>
      {blocks.map((b, i) => {
        const k = `b${i}`;
        switch (b.t) {
          case "h": {
            const level = Math.min(6, b.level + headingOffset);
            const H = `h${level}` as "h2";
            return (
              <H key={k} className={`${headingClass[level]} mt-2`}>
                {renderInline(b.text, k)}
              </H>
            );
          }
          case "p":
            return <p key={k}>{renderInline(b.text, k)}</p>;
          case "ul":
          case "ol": {
            const L = b.t;
            return (
              <L key={k} className={`${L === "ul" ? "list-disc" : "list-decimal"} flex flex-col gap-1 pl-6`}>
                {b.items.map((it, j) => (
                  <li key={j}>{renderInline(it, `${k}-${j}`)}</li>
                ))}
              </L>
            );
          }
          case "quote":
            return (
              <blockquote key={k} className="border-l-4 border-border-strong/60 pl-4 text-fg-muted">
                {renderInline(b.text, k)}
              </blockquote>
            );
          case "code":
            return (
              <pre key={k} className="overflow-x-auto rounded-lg bg-surface-2 p-3 font-mono text-sm">
                <code>{b.text}</code>
              </pre>
            );
          case "hr":
            return <hr key={k} className="border-border" />;
        }
      })}
    </div>
  );
}
