// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Plain-text email templates. Emails carry links into the portal and non-sensitive merge fields
 * only, never amounts, tax IDs or bank details (COMM-01 Sec). Wording is original to this project.
 */
export interface RenderedEmail {
  subject: string;
  text: string;
  headers?: Record<string, string>;
}

type Data = Record<string, unknown>;
type Ctx = { orgName: string; appOrigin: string };

const str = (v: unknown) => (typeof v === "string" ? v : "");
/** Only same-origin links are ever placed in an email, whatever the stored data says. */
function link(ctx: Ctx, path: string) {
  const url = new URL(path, ctx.appOrigin);
  if (url.origin !== new URL(ctx.appOrigin).origin) throw new Error("Refusing to render an off-site link");
  return url.toString();
}
const footer = (ctx: Ctx) =>
  `\n\n— ${ctx.orgName}\nSent via Open Syndicator. Sign in to the investor portal to see details.`;

/** The token goes in the fragment, which browsers never send to a server or in a Referer header. */
const resetLink = (d: Data, ctx: Ctx) => link(ctx, `/reset-password#token=${str(d.resetToken)}`);

const TEMPLATES: Record<string, (d: Data, ctx: Ctx) => RenderedEmail> = {
  invitation: (d, ctx) => ({
    subject: `You're invited to ${ctx.orgName}'s investor portal`,
    text: `${ctx.orgName} has invited you to their investor portal.\n\nSet up your account: ${link(ctx, new URL(str(d.acceptUrl), ctx.appOrigin).pathname)}\n\nThis link expires in 14 days. If you weren't expecting it, you can ignore this email.${footer(ctx)}`,
  }),
  account_ready: (d, ctx) => ({
    subject: `Your Open Syndicator account for ${ctx.orgName} is ready`,
    text:
      `An Open Syndicator account was created for ${ctx.orgName}, with you as its administrator.\n\n` +
      (d.resetToken
        ? `Choose your password: ${resetLink(d, ctx)}\n\nThis link expires in 7 days. After that, use "Forgot password?" on the sign-in page to get a new one.`
        : `Sign in with your existing Open Syndicator password: ${link(ctx, "/login")}`) +
      `\n\nYou'll need an authenticator app or passkey to sign in as an administrator.`,
  }),
  password_reset: (d, ctx) => ({
    subject: "Reset your Open Syndicator password",
    text: `Someone asked to reset the password for this email address.\n\nChoose a new password: ${resetLink(d, ctx)}\n\nThis link works once and expires in 1 hour. If you didn't ask for it, ignore this email; your password hasn't changed.`,
  }),
  password_changed: (_d, ctx) => ({
    subject: "Security notice: your Open Syndicator password was changed",
    text: `The password for your account was just changed, and other devices were signed out.\n\nIf this wasn't you, reset your password now: ${link(ctx, "/forgot-password")}\n\nThen contact ${ctx.orgName} by phone, using a number you already have.`,
  }),
  ach_payment_returned: (d, ctx) => ({
    subject: "An ACH payment was returned",
    text: `An ACH payment was recorded as returned or failed.\n\nReview it and arrange payment again: ${link(ctx, d.kind === "capital_call" ? `/app/capital-calls/${str(d.id)}` : `/app/distributions/${str(d.id)}`)}\n\n— ${ctx.orgName}\nSent via Open Syndicator.`,
  }),
  funding_instructions_changed: (d, ctx) => ({
    subject: `Security notice: funding instructions changed for ${str(d.offeringName)}`,
    text: `The wire/funding instructions for "${str(d.offeringName)}" were changed.\n\nIf you didn't expect this change, review it now and contact your team by phone before any investor wires funds: ${link(ctx, `/app/offerings/${str(d.offeringId)}`)}${footer(ctx)}`,
  }),
  capital_call_notice: (d, ctx) => ({
    subject: `Capital call from ${ctx.orgName}`,
    text: `${ctx.orgName} has issued a capital call due ${str(d.dueDate)}.\n\nSee the amount and payment instructions in your portal: ${link(ctx, "/portal/investments")}\n\nAlways confirm wire instructions by phone using a number you already have.${footer(ctx)}`,
  }),
  capital_call_reminder: (d, ctx) => ({
    subject: `Reminder: capital call due ${str(d.dueDate)}`,
    text: `This is a reminder that a capital call from ${ctx.orgName} is due ${str(d.dueDate)} and hasn't been fully received yet.\n\nDetails: ${link(ctx, "/portal/investments")}${footer(ctx)}`,
  }),
  distribution_bank_details_request: (_d, ctx) => ({
    subject: `Confirm your bank details for a distribution from ${ctx.orgName}`,
    text: `${ctx.orgName} is preparing a distribution to you by direct deposit (ACH). Bank details aren't kept on file, so please confirm the account to pay for this distribution.\n\nConfirm them in your portal: ${link(ctx, "/portal/bank-details")}\n\nNo one from ${ctx.orgName} will ask for your account number by email. If you weren't expecting this, contact them by phone using a number you already have.${footer(ctx)}`,
  }),
  distribution_bank_details_confirmed: (d, ctx) => ({
    subject: d.changed
      ? `Security notice: new bank account entered for a distribution`
      : `Bank details confirmed for a distribution`,
    text:
      (d.by === "sponsor"
        ? `${ctx.orgName} entered bank details on your behalf for an upcoming distribution.`
        : `Bank details were confirmed in your investor portal for an upcoming distribution.`) +
      (d.changed
        ? ` The account is new or different from the one used last time, so it can't be paid for 24 hours.\n\nIf you didn't make this change, contact ${ctx.orgName} by phone right away, using a number you already have.`
        : ` It's the same account as last time.`) +
      `\n\nReview it: ${link(ctx, "/portal/bank-details")}${footer(ctx)}`,
  }),
  document_published: (_d, ctx) => ({
    subject: `New document from ${ctx.orgName}`,
    text: `${ctx.orgName} posted a new document for you.\n\nView it in your portal: ${link(ctx, "/portal/documents")}${footer(ctx)}`,
  }),
  tax_document_available: (_d, ctx) => ({
    subject: `Your tax documents from ${ctx.orgName} are ready`,
    text: `Your tax documents from ${ctx.orgName} are available.\n\nDownload them from the Tax Center: ${link(ctx, "/portal/tax-center")}${footer(ctx)}`,
  }),
  investor_update: (d, ctx) => {
    const token = str(d.trackingToken);
    const unsub = link(ctx, `/api/u/${token}`);
    return {
      subject: str(d.subject) || `Update from ${ctx.orgName}`,
      text:
        `${ctx.orgName} posted an update: "${str(d.subject)}".\n\nRead it in your portal: ${link(ctx, `/api/t/c/${token}`)}` +
        (d.isMarketing ? `\n\nDon't want these emails? Unsubscribe: ${unsub}` : "") +
        footer(ctx),
      // RFC 8058 one-click unsubscribe, marketing only.
      headers: d.isMarketing
        ? { "List-Unsubscribe": `<${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
        : undefined,
    };
  },
  report_ready: (d, ctx) => ({
    subject: "Your export is ready",
    text: `The ${str(d.kind).replace(/_/g, " ")} export you requested is ready. Download it within 7 days: ${link(ctx, "/app/reports")}${footer(ctx)}`,
  }),
  tax_document_corrected: (_d, ctx) => ({
    subject: `Corrected tax document from ${ctx.orgName}`,
    text: `${ctx.orgName} issued a corrected tax document that replaces the one you received earlier.\n\nDownload it from the Tax Center: ${link(ctx, "/portal/tax-center")}${footer(ctx)}`,
  }),
};

export function renderEmail(template: string, data: Data, ctx: Ctx): RenderedEmail {
  const t = TEMPLATES[template];
  if (!t) throw new Error(`Unknown email template: ${template}`);
  return t(data, ctx);
}

export const TEMPLATE_NAMES = Object.keys(TEMPLATES);
