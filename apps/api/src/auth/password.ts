// SPDX-License-Identifier: AGPL-3.0-only
import { hash, verify } from "@node-rs/argon2";

/** Argon2id with OWASP-recommended parameters (19 MiB, 2 iterations, 1 lane). */
// algorithm 2 = Argon2id (the package exports it as a const enum, unusable with verbatimModuleSyntax).
const OPTS = { algorithm: 2 as const, memoryCost: 19456, timeCost: 2, parallelism: 1 };

export const MIN_PASSWORD_LENGTH = 12;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, OPTS);
}

export async function verifyPassword(hashed: string, password: string): Promise<boolean> {
  try {
    return await verify(hashed, password);
  } catch {
    return false;
  }
}

// A real hash of a random value, verified against when the user doesn't exist, so response time
// doesn't reveal which emails have accounts.
let dummy: Promise<string> | null = null;
export async function dummyVerify(password: string): Promise<false> {
  dummy ??= hashPassword("not-a-real-password-" + Math.random());
  await verifyPassword(await dummy, password);
  return false;
}

/** Lockout with exponential backoff after 5 failures: 1, 2, 4 … minutes, capped at 1 hour. */
export function lockoutSeconds(failedCount: number): number {
  if (failedCount < 5) return 0;
  return Math.min(60 * 2 ** (failedCount - 5), 3600);
}
