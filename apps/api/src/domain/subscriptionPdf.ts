// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from "node:crypto";
import PDFDocument from "pdfkit";

/**
 * Subscription agreement PDF (SUB-01), rendered from the canonical JSON the investor signs.
 *
 * The signature binds to SHA-256 of the canonical content, not to these PDF bytes. The PDF prints
 * that hash, embeds the exact content as `subscription.json` and reproduces it in an appendix, so
 * anyone can check the PDF against the stored hash. Names that aren't part of the canonical
 * content (sponsor, class) are shown for readability only.
 *
 * The agreement text is a placeholder: subscription templates must be written with securities
 * counsel before any real offering (docs/FUTURE_TASKS.md). Every page says so in its footer.
 */

export type SubscriptionPdfStage = "preview" | "signed" | "countersigned";

export interface SignatureEvidence {
  name: string;
  signedAt: Date;
  consentedAt: Date;
  ip: string | null;
  userAgent: string | null;
  documentSha256: Buffer;
}

export interface SubscriptionPdfInput {
  stage: SubscriptionPdfStage;
  subscriptionId: string;
  /** Canonical JSON (exact bytes the hash is computed over). */
  content: string;
  /** The hash the signatures bind to (subscriptions.document_sha256); null for a preview. */
  contentSha256: Buffer | null;
  sponsorName: string;
  className: string | null;
  consentText: string;
  investor?: SignatureEvidence | null;
  countersignature?: SignatureEvidence | null;
  generatedAt: Date;
}

interface CanonicalDoc {
  template: string;
  offering: { id: string; name: string; exemption: string };
  subscriber: { entityId: string | null; legalName: string | null; type: string | null };
  classId: string | null;
  amountCents: string;
  answers: Record<string, unknown>;
  accreditation: { method: string | null; reps: Record<string, unknown> };
}

const PAGE = { size: "LETTER", margin: 72 } as const;
const INK = "#1a1a1a";
const MUTED = "#5c5c5c";
const RULE = "#c8c8c8";

const ENTITY_TYPES: Record<string, string> = {
  individual: "Individual",
  joint: "Joint",
  llc: "Limited liability company",
  lp: "Limited partnership",
  corporation: "Corporation",
  trust: "Trust",
  ira: "IRA",
  sdira: "Self-directed IRA",
  other: "Other",
};
const ACCREDITATION_METHODS: Record<string, string> = {
  self_cert: "Self-certification",
  min_investment: "Minimum investment (representations below)",
  third_party: "Third-party verification",
};
const REPS: Record<string, string> = {
  accredited: "The subscriber is an accredited investor.",
  notThirdPartyFinanced:
    "The investment is not financed by a third party for the specific purpose of investing.",
};

// Characters the standard PDF fonts can draw (WinAnsiEncoding). Anything else is transliterated or
// replaced in the visible text; the embedded subscription.json keeps the exact content.
const WIN_ANSI_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
// Letters with no Unicode decomposition to an ASCII base.
const TRANSLIT: Record<string, string> = {
  Ł: "L",
  ł: "l",
  Đ: "D",
  đ: "d",
  Ħ: "H",
  ħ: "h",
  ı: "i",
  Ŀ: "L",
  ŀ: "l",
  Ŧ: "T",
  ŧ: "t",
};
function drawable(s: string): string {
  let out = "";
  for (const ch of s.replace(/\r\n?/g, "\n").replace(/\t/g, "  ")) {
    const c = ch.codePointAt(0)!;
    if (ch === "\n" || (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI_EXTRA.has(ch)) {
      out += ch;
      continue;
    }
    const base = (TRANSLIT[ch] ?? ch).normalize("NFKD").replace(/\p{M}/gu, "");
    out +=
      [...base].every((b) => b.codePointAt(0)! >= 0x20 && b.codePointAt(0)! <= 0x7e) && base ? base : "?";
  }
  return out;
}

export function formatUsd(cents: string): string {
  const v = BigInt(cents);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const dollars = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}$${dollars}.${(abs % 100n).toString().padStart(2, "0")}`;
}

function utc(d: Date): string {
  return `${d
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, "")} UTC`;
}

function humanizeKey(k: string): string {
  const spaced = k
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function answerValue(v: unknown): string {
  if (v === true) return "Yes";
  if (v === false) return "No";
  if (v === null || v === undefined || v === "") return "—";
  return typeof v === "string" ? v : JSON.stringify(v);
}

export function sha256Hex(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

/** Render the PDF. Pure: the same input gives the same text and layout. */
export async function renderSubscriptionPdf(input: SubscriptionPdfInput): Promise<Buffer> {
  const doc = JSON.parse(input.content) as CanonicalDoc;
  const computed = sha256Hex(input.content);
  const stored = input.contentSha256?.toString("hex") ?? null;
  const stageLabel =
    input.stage === "preview"
      ? "Preview: not signed"
      : input.stage === "signed"
        ? "Signed by subscriber"
        : "Signed and countersigned";
  const title = `Subscription Agreement: ${doc.offering.name}`;

  const pdf = new PDFDocument({
    ...PAGE,
    bufferPages: true,
    lang: "en-US",
    displayTitle: true,
    info: {
      Title: drawable(title),
      Author: drawable(input.sponsorName),
      Subject: `Subscription ${input.subscriptionId} (${stageLabel})`,
      Creator: "Open Syndicator",
      Producer: "Open Syndicator (PDFKit)",
      Keywords: `template:${doc.template} sha256:${stored ?? computed}`,
      CreationDate: input.generatedAt,
      ModDate: input.generatedAt,
    },
  });
  const chunks: Buffer[] = [];
  pdf.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });

  // The canonical content travels with the PDF so the hash can be checked byte for byte.
  pdf.file(Buffer.from(input.content, "utf8"), {
    name: "subscription.json",
    type: "application/json",
    description: "Canonical subscription content. Its SHA-256 is the hash the signatures bind to.",
    creationDate: input.generatedAt,
    modifiedDate: input.generatedAt,
  });

  const left = pdf.page.margins.left;
  const width = pdf.page.width - pdf.page.margins.left - pdf.page.margins.right;
  const text = (s: string, opts: PDFKit.Mixins.TextOptions = {}) => pdf.text(drawable(s), opts);

  const heading = (s: string) => {
    if (pdf.y > pdf.page.height - pdf.page.margins.bottom - 90) pdf.addPage();
    pdf.moveDown(1.1);
    pdf.font("Helvetica-Bold").fontSize(10.5).fillColor(INK);
    text(s.toUpperCase(), { characterSpacing: 0.6 });
    const y = pdf.y + 3;
    pdf
      .moveTo(left, y)
      .lineTo(left + width, y)
      .lineWidth(0.5)
      .strokeColor(RULE)
      .stroke();
    pdf.y = y + 7;
  };

  /** Label / value rows in two columns. */
  const rows = (items: [string, string][], labelWidth = 150) => {
    for (const [label, value] of items) {
      const mono = /^[0-9a-f]{64}$/.test(value); // hashes: fixed width, never wrapped mid-word
      pdf.font(mono ? "Courier" : "Helvetica").fontSize(mono ? 8.5 : 9.5);
      const valueHeight = pdf.heightOfString(drawable(value), { width: width - labelWidth });
      if (pdf.y + valueHeight > pdf.page.height - pdf.page.margins.bottom) pdf.addPage();
      const y = pdf.y;
      pdf.font("Helvetica").fontSize(9.5).fillColor(MUTED);
      text(label, { width: labelWidth - 10 });
      const afterLabel = pdf.y;
      pdf.y = y;
      pdf
        .font(mono ? "Courier" : "Helvetica")
        .fontSize(mono ? 8.5 : 9.5)
        .fillColor(INK);
      pdf.text(drawable(value), left + labelWidth, y + (mono ? 1 : 0), { width: width - labelWidth });
      pdf.x = left;
      pdf.y = Math.max(pdf.y, afterLabel) + 3;
    }
  };

  const para = (s: string, opts: PDFKit.Mixins.TextOptions = {}) => {
    pdf.font("Helvetica").fontSize(9.5).fillColor(INK);
    text(s, { width, align: "left", lineGap: 1.5, ...opts });
    pdf.moveDown(0.5);
  };

  // ---- Title block ----
  pdf.font("Helvetica").fontSize(9).fillColor(MUTED);
  text(input.sponsorName);
  pdf.moveDown(0.3);
  pdf.font("Helvetica-Bold").fontSize(17).fillColor(INK);
  text("Subscription Agreement");
  pdf.font("Helvetica").fontSize(12).fillColor(INK);
  text(doc.offering.name);
  pdf.moveDown(0.4);
  pdf.font("Helvetica").fontSize(9).fillColor(MUTED);
  text(`${stageLabel}  ·  Subscription ${input.subscriptionId}`);

  // Draft notice, boxed, above the fold.
  pdf.moveDown(0.8);
  const boxY = pdf.y;
  const notice =
    `DRAFT TEMPLATE (${doc.template}). This agreement text is a placeholder and has not been ` +
    "reviewed by securities counsel. It must not be used for a real offering.";
  pdf.font("Helvetica").fontSize(8.5);
  const noticeH = pdf.heightOfString(notice, { width: width - 16 });
  pdf
    .rect(left, boxY, width, noticeH + 12)
    .lineWidth(0.75)
    .strokeColor(MUTED)
    .stroke();
  pdf.fillColor(INK);
  pdf.text(notice, left + 8, boxY + 6, { width: width - 16 });
  pdf.x = left;
  pdf.y = boxY + noticeH + 12;

  // ---- 1. Offering ----
  heading("1. Offering");
  rows([
    ["Offering", doc.offering.name],
    ["Sponsor", input.sponsorName],
    [
      "Exemption",
      doc.offering.exemption === "506c" ? "Regulation D, Rule 506(c)" : "Regulation D, Rule 506(b)",
    ],
    ["Class", input.className ?? doc.classId ?? "—"],
  ]);

  // ---- 2. Subscriber ----
  heading("2. Subscriber");
  rows([
    ["Subscriber (legal name)", doc.subscriber.legalName ?? "—"],
    ["Entity type", doc.subscriber.type ? (ENTITY_TYPES[doc.subscriber.type] ?? doc.subscriber.type) : "—"],
    ["Subscription amount", formatUsd(doc.amountCents)],
  ]);

  // ---- 3. Terms (placeholder) ----
  heading("3. Subscription");
  para(
    `[Draft template text] The subscriber named above subscribes for interests in ${doc.offering.name} ` +
      `in the amount of ${formatUsd(doc.amountCents)}, on the terms of the offering documents provided ` +
      `by ${input.sponsorName}. The sponsor may accept or reject this subscription in whole or in part. ` +
      "This subscription is binding on the subscriber once signed and becomes effective when countersigned " +
      "and accepted by the sponsor.",
  );

  // ---- 4. Investor answers ----
  heading("4. Subscriber questionnaire");
  const answers = Object.entries(doc.answers ?? {});
  if (answers.length) rows(answers.map(([k, v]) => [humanizeKey(k), answerValue(v)]));
  else para("No questionnaire answers were provided.");

  // ---- 5. Accreditation ----
  heading("5. Accredited investor status");
  const method = doc.accreditation?.method;
  rows([["Method", method ? (ACCREDITATION_METHODS[method] ?? method) : "Not provided"]]);
  const reps = Object.entries(doc.accreditation?.reps ?? {});
  if (reps.length) {
    pdf.moveDown(0.3);
    rows(
      reps.map(([k, v]) => [v === true ? "Represented" : "Not represented", REPS[k] ?? humanizeKey(k)]),
      150,
    );
  }

  // ---- 6. Electronic signature consent ----
  heading("6. Consent to electronic records and signatures");
  para(input.consentText);

  // ---- 7. Signatures ----
  heading("7. Signatures");
  const sigBlock = (
    role: string,
    who: string,
    sig: SignatureEvidence | null | undefined,
    pending: string,
  ) => {
    if (pdf.y > pdf.page.height - pdf.page.margins.bottom - 130) pdf.addPage();
    pdf.font("Helvetica-Bold").fontSize(9.5).fillColor(INK);
    text(role);
    pdf.font("Helvetica").fontSize(9).fillColor(MUTED);
    text(who);
    pdf.moveDown(0.4);
    if (!sig) {
      const y = pdf.y + 18;
      pdf
        .moveTo(left, y)
        .lineTo(left + 260, y)
        .lineWidth(0.5)
        .strokeColor(INK)
        .stroke();
      pdf.y = y + 4;
      pdf.font("Helvetica").fontSize(8.5).fillColor(MUTED);
      text(pending);
      pdf.moveDown(0.8);
      return;
    }
    pdf.font("Helvetica-Oblique").fontSize(14).fillColor(INK);
    text(`/s/ ${sig.name}`);
    const y = pdf.y + 2;
    pdf
      .moveTo(left, y)
      .lineTo(left + 260, y)
      .lineWidth(0.5)
      .strokeColor(INK)
      .stroke();
    pdf.y = y + 6;
    rows(
      [
        ["Typed signature", sig.name],
        ["Signed", utc(sig.signedAt)],
        ["Consented to e-sign", utc(sig.consentedAt)],
        ...(sig.ip ? ([["IP address", sig.ip]] as [string, string][]) : []),
        ...(sig.userAgent ? ([["User agent", sig.userAgent]] as [string, string][]) : []),
        ["Signed content SHA-256", sig.documentSha256.toString("hex")],
      ],
      130,
    );
    pdf.moveDown(0.6);
  };
  sigBlock(
    "Subscriber",
    doc.subscriber.legalName ?? "",
    input.stage === "preview" ? null : input.investor,
    input.stage === "preview" ? "Preview only. Sign in the investor portal." : "Not signed",
  );
  sigBlock(
    "Accepted and countersigned by the sponsor",
    input.sponsorName,
    input.stage === "countersigned" ? input.countersignature : null,
    "Pending countersignature",
  );

  // ---- 8. Integrity ----
  heading("8. Document integrity");
  if (stored) {
    rows([["SHA-256 of canonical content", stored]], 130);
    const ok = stored === computed;
    para(
      ok
        ? "Verified: the canonical content embedded in this PDF (attachment subscription.json, reproduced " +
            "in the appendix) hashes to the value above, which is the hash the signatures bind to."
        : `Warning: the embedded content hashes to ${computed}, which does not match the signed hash. ` +
            "Rely on the platform's signature record, not this PDF.",
    );
  } else {
    rows([["SHA-256 of canonical content", computed]], 130);
    para(
      "This is an unsigned preview. The hash is computed when you submit; you confirm it when you sign. " +
        "If any answer changes, the hash changes.",
    );
  }
  pdf.font("Helvetica").fontSize(8).fillColor(MUTED);
  text(`Generated ${utc(input.generatedAt)}. Template ${doc.template}.`);

  // ---- Appendix: canonical content ----
  pdf.addPage();
  pdf.font("Helvetica-Bold").fontSize(10.5).fillColor(INK);
  text("APPENDIX: CANONICAL CONTENT", { characterSpacing: 0.6 });
  pdf.moveDown(0.4);
  para(
    "The exact UTF-8 bytes below (also attached as subscription.json) are the input to SHA-256. " +
      "Line breaks here are for display only and are not part of the content.",
  );
  pdf.font("Courier").fontSize(7.5).fillColor(INK);
  // Break anywhere: JSON has few spaces, so wrap by characters at a fixed width.
  const perLine = Math.floor(width / pdf.widthOfString("0"));
  const flat = drawable(input.content);
  for (let i = 0; i < flat.length; i += perLine)
    pdf.text(flat.slice(i, i + perLine), left, pdf.y, { width: width + 4 });

  // ---- Footer on every page ----
  const range = pdf.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    pdf.switchToPage(i);
    const bottom = pdf.page.margins.bottom;
    pdf.page.margins.bottom = 0; // writing inside the margin must not add a page
    const fy = pdf.page.height - 48;
    pdf
      .moveTo(left, fy - 6)
      .lineTo(left + width, fy - 6)
      .lineWidth(0.5)
      .strokeColor(RULE)
      .stroke();
    pdf.font("Helvetica").fontSize(7).fillColor(MUTED);
    pdf.text(
      `DRAFT TEMPLATE ${doc.template}: not reviewed by counsel; not for use in a real offering.` +
        (input.stage === "preview" ? "  PREVIEW, NOT SIGNED." : ""),
      left,
      fy,
      { width: width - 70, lineBreak: false },
    );
    pdf.text(`Page ${i - range.start + 1} of ${range.count}`, left + width - 70, fy, {
      width: 70,
      align: "right",
      lineBreak: false,
    });
    pdf.page.margins.bottom = bottom;
  }

  pdf.end();
  return done;
}
