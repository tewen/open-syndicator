import type { TierType } from "@/lib/api";

export const TIER_LABEL: Record<TierType, string> = {
  return_of_capital: "Return of capital",
  preferred_return: "Preferred return",
  catch_up: "GP catch-up",
  split: "Profit split",
  irr_hurdle: "IRR hurdle",
  multiple_hurdle: "Equity multiple hurdle",
  pro_rata: "Pro rata",
  mgmt_fee: "Management fee",
  custom: "Custom",
};
