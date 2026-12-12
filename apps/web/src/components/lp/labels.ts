// SPDX-License-Identifier: AGPL-3.0-only
import type { DocumentCategory } from "@/lib/api";

export const CATEGORY_LABEL: Record<DocumentCategory, string> = {
  k1: "Tax form",
  sub_doc: "Subscription",
  report: "Report",
  notice: "Notice",
  other: "Other",
};

export const TRANSACTION_LABEL: Record<string, string> = {
  contribution: "Contribution",
  return_of_capital: "Return of capital",
  pref_paid: "Preferred return",
  profit: "Profit distribution",
};
