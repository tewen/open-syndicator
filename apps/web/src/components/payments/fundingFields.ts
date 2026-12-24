// SPDX-License-Identifier: AGPL-3.0-only
/** Fields for paying a capital call, in display order. The API stores them by key. */
export const WIRE_FIELDS = [
  { key: "bankName", label: "Bank name" },
  { key: "accountName", label: "Account name" },
  { key: "routingNumber", label: "Routing number" },
  { key: "accountNumber", label: "Account number" },
  { key: "reference", label: "Reference" },
] as const;

export const CHECK_FIELDS = [
  { key: "payableTo", label: "Payable to" },
  { key: "mailTo", label: "Mail to" },
  { key: "memo", label: "Memo" },
] as const;
