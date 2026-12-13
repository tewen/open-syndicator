// SPDX-License-Identifier: AGPL-3.0-only
import { HttpError } from "../lib/context";

/**
 * Bank account tokenization (spec §6.1 item 5): we store only a provider token and last4. The full
 * account number is fetched from the provider's vault at export time and never persisted
 * (DIST-03 Sec). Real providers (Plaid, Dwolla, Stripe, Modern Treasury) implement this in Phase 2.
 */
export interface BankVault {
  readonly provider: string;
  /** Returns the full account number for a token. Callers must not log or store the result. */
  revealAccountNumber(token: string): Promise<string>;
}

/**
 * Development-only vault: tokens look like `devtok_<base64url(accountNumber)>`. It exists so the
 * NACHA export can be exercised end to end without a provider. Refuses to run in production.
 */
export class DevBankVault implements BankVault {
  readonly provider = "dev";

  constructor() {
    if (process.env.NODE_ENV === "production") throw new Error("DevBankVault must not be used in production");
  }

  static tokenFor(accountNumber: string): string {
    return `devtok_${Buffer.from(accountNumber).toString("base64url")}`;
  }

  async revealAccountNumber(token: string): Promise<string> {
    if (!token.startsWith("devtok_")) throw new Error("Unknown dev token");
    return Buffer.from(token.slice(7), "base64url").toString();
  }
}

/**
 * Production default until a real provider is wired in (Phase 2): the API starts, and only the NACHA
 * export, the one caller that needs a full account number, fails with a clear error.
 */
export class UnconfiguredBankVault implements BankVault {
  readonly provider = "none";

  async revealAccountNumber(): Promise<string> {
    throw new HttpError(
      501,
      "bank_vault_unconfigured",
      "No bank account vault is configured, so NACHA files cannot be generated in this deployment",
    );
  }
}
