// SPDX-License-Identifier: AGPL-3.0-only
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Tx } from "@os/db";

/**
 * Password reset links. The token is the reset row's id signed with SESSION_SECRET. Only the id is
 * stored (in password_resets and the email outbox); the worker derives the token when it sends the
 * email, so a leaked database or backup can't be used to take over accounts.
 */

export const RESET_MINUTES = 60;
/** New accounts created by the super admin get longer to set their first password. */
export const WELCOME_DAYS = 7;
/** Reset emails per user per hour, so the form can't be used to flood someone's inbox. */
export const MAX_RESETS_PER_HOUR = 3;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const sign = (secret: Buffer, id: string) =>
  createHmac("sha256", secret).update(`password-reset:${id}`).digest();

export function passwordResetToken(secret: Buffer, resetId: string): string {
  return `${resetId}.${sign(secret, resetId).toString("base64url")}`;
}

/** The reset id if the signature is valid. The caller still checks expiry and use in the database. */
export function verifyPasswordResetToken(secret: Buffer, token: string): string | null {
  const [id, mac] = token.split(".");
  if (!id || !mac || !UUID.test(id)) return null;
  const given = Buffer.from(mac, "base64url");
  const expected = sign(secret, id);
  return given.length === expected.length && timingSafeEqual(given, expected) ? id : null;
}

export async function createPasswordReset(
  tx: Tx,
  opts: { userId: string; minutes: number; ip: string | null },
): Promise<string> {
  const [row] = await tx<{ id: string }[]>`
    INSERT INTO password_resets (user_id, expires_at, ip)
    VALUES (${opts.userId}, now() + make_interval(mins => ${opts.minutes}), ${opts.ip}) RETURNING id`;
  return row!.id;
}
