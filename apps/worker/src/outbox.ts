// SPDX-License-Identifier: AGPL-3.0-only
import { withTenant, type Sql } from "@os/db";
import { passwordResetToken } from "@os/api";
import type { Transporter } from "nodemailer";
import { renderEmail } from "./templates";

/**
 * Drain due outbox emails. Each email is claimed inside its own tenant transaction with
 * FOR UPDATE SKIP LOCKED, so several workers can run safely and an email is sent at most once
 * per successful commit. Failures back off exponentially (1, 2, 4 … minutes, 8 attempts).
 */
export async function drainOutbox(
  sql: Sql,
  mailer: Transporter,
  opts: { from: string; appOrigin: string; sessionSecret: Buffer; limit?: number },
) {
  const due = await sql<
    { organization_id: string; id: string }[]
  >`SELECT * FROM os_due_outbox(${opts.limit ?? 100})`;
  let sent = 0;
  let failed = 0;
  for (const item of due) {
    await withTenant(sql, { orgId: item.organization_id, userId: null }, async (tx) => {
      const [row] = await tx<
        {
          id: string;
          to_email: string;
          cc: string[];
          bcc: string[];
          template: string;
          data_json: Record<string, unknown>;
          is_marketing: boolean;
          attempts: number;
          org_name: string;
          opted_out: boolean | null;
        }[]
      >`
        SELECT e.id, e.to_email, e.cc, e.bcc, e.template, e.data_json, e.is_marketing, e.attempts, o.name AS org_name,
               (SELECT bool_or(c.marketing_opt_out) FROM contacts c WHERE lower(c.email) = lower(e.to_email)) AS opted_out
        FROM email_outbox e JOIN organizations o ON o.id = e.organization_id
        WHERE e.id = ${item.id} AND e.sent_at IS NULL FOR UPDATE OF e SKIP LOCKED`;
      if (!row) return;
      // Marketing mail respects unsubscribe; transactional notices (calls, K-1s) always go (COMM-01).
      if (row.is_marketing && row.opted_out) {
        await tx`UPDATE email_outbox SET sent_at = now(), last_error = 'suppressed: unsubscribed' WHERE id = ${row.id}`;
        return;
      }
      try {
        // Only the reset's id is stored; the link's token is derived here (auth/passwordReset.ts).
        const { resetId } = row.data_json;
        const data =
          typeof resetId === "string"
            ? { ...row.data_json, resetToken: passwordResetToken(opts.sessionSecret, resetId) }
            : row.data_json;
        const msg = renderEmail(row.template, data, {
          orgName: row.org_name,
          appOrigin: opts.appOrigin,
        });
        await mailer.sendMail({
          from: opts.from,
          to: row.to_email,
          cc: row.cc,
          bcc: row.bcc,
          subject: msg.subject,
          text: msg.text,
          headers: msg.headers,
        });
        await tx`UPDATE email_outbox SET sent_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = ${row.id}`;
        sent++;
      } catch (e) {
        const backoffMinutes = 2 ** row.attempts;
        await tx`UPDATE email_outbox SET attempts = attempts + 1, last_error = ${(e as Error).message.slice(0, 300)},
                 send_after = now() + make_interval(mins => ${backoffMinutes}) WHERE id = ${row.id}`;
        failed++;
      }
    });
  }
  return { sent, failed };
}
