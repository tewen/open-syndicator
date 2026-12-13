// SPDX-License-Identifier: AGPL-3.0-only
import type { NachaSettings } from "@/lib/api";

/** Originator fields for NACHA files, shared by Settings and the export dialog. */
export const NACHA_FIELDS: Array<{
  key: Exclude<keyof NachaSettings, "secCode">;
  label: string;
  hint?: string;
  pattern?: RegExp;
  max?: number;
}> = [
  { key: "immediateDestination", label: "Bank routing number (immediate destination)", pattern: /^\d{9}$/ },
  { key: "immediateDestinationName", label: "Bank name", max: 23 },
  {
    key: "immediateOrigin",
    label: "Immediate origin",
    hint: "Usually your company ID, as given by your bank.",
    max: 10,
  },
  { key: "immediateOriginName", label: "Origin name", max: 23 },
  { key: "companyName", label: "Company name", max: 16 },
  { key: "companyIdentification", label: "Company identification", max: 10 },
  { key: "originatingDfiId", label: "Originating bank ID (8 digits)", pattern: /^\d{8}$/ },
];
