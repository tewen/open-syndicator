// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Central authorization policy (PLT-03). Deny by default; all checks run server-side.
 *
 * Roles grant actions. Membership scopes narrow which funds, offerings, document categories and
 * fields a principal can see. Object ownership (e.g. an LP's own positions) is enforced in queries
 * by the route that loads the object, using the helpers below.
 */

export const ROLES = ["gp_admin", "gp_staff", "gp_readonly", "lp_investor", "lp_delegate"] as const;
export type Role = (typeof ROLES)[number];

export const ACTIONS = [
  "org:read",
  "org:update",
  /** Turning safeguards such as dual control on or off. */
  "org:security",
  "members:manage",
  "contact:read",
  "contact:write",
  "entity:read",
  "entity:write",
  "entity:reveal_tax_id",
  "fund:read",
  "fund:write",
  "captable:read",
  "offering:read",
  "offering:write",
  "commitment:read",
  "commitment:write",
  "subscription:read",
  "subscription:write",
  "subscription:countersign",
  "capital_call:read",
  "capital_call:write",
  "capital_call:activate",
  "funding:record",
  "funding_instructions:write",
  "waterfall:read",
  "waterfall:write",
  "distribution:read",
  "distribution:write",
  "distribution:authorize",
  "payment:export",
  "bank:read",
  "bank:write",
  "document:read",
  "document:write",
  "document:publish",
  "communication:read",
  "communication:write",
  "audit:read",
  "audit:export",
  "report:export",
  "import:run",
  // LP portal
  "lp:portal",
  "lp:documents",
  "lp:tax_documents",
  "lp:sign",
  "lp:subscribe",
  "lp:bank",
  "lp:delegates",
] as const;
export type Action = (typeof ACTIONS)[number];

const GP_READ: Action[] = ACTIONS.filter(
  (a) => (a.endsWith(":read") && !a.startsWith("lp:")) || a === "captable:read",
) as Action[];

const GP_STAFF: Action[] = [
  ...GP_READ,
  "contact:write",
  "entity:write",
  "entity:reveal_tax_id",
  "fund:write",
  "offering:write",
  "commitment:write",
  "subscription:write",
  "capital_call:write",
  "funding:record",
  "distribution:write",
  "document:write",
  "communication:write",
  "report:export",
  "import:run",
];

const GP_ADMIN: Action[] = ACTIONS.filter((a) => !a.startsWith("lp:")) as Action[];

const MATRIX: Record<Role, ReadonlySet<Action>> = {
  gp_admin: new Set(GP_ADMIN),
  gp_staff: new Set(GP_STAFF),
  gp_readonly: new Set(GP_READ),
  lp_investor: new Set<Action>([
    "lp:portal",
    "lp:documents",
    "lp:tax_documents",
    "lp:sign",
    "lp:subscribe",
    "lp:bank",
    "lp:delegates",
  ]),
  // CPA/advisor: read-only, tax documents only by default. Never bank data, never signing (PLT-03 AC).
  lp_delegate: new Set<Action>(["lp:portal", "lp:tax_documents"]),
};

/** Actions that require re-authentication within the last 5 minutes (PLT-02). */
export const STEP_UP_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  "payment:export",
  "distribution:authorize",
  "bank:write",
  "lp:bank",
  "funding_instructions:write",
  "report:export",
  "audit:export",
  "members:manage",
]);
/**
 * Money movement and bank changes: the step-up must use a second factor (TOTP or passkey); the
 * account password alone is not enough (QUESTIONS.md #19).
 */
export const STEP_UP_MFA_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  "org:security",
  "payment:export",
  "distribution:authorize",
  "bank:write",
  "lp:bank",
  "funding_instructions:write",
]);

export const STEP_UP_MAX_AGE_MS = 5 * 60 * 1000;

export interface Scopes {
  /** If set, only these funds are visible. */
  funds?: string[];
  offerings?: string[];
  /** Document categories visible (k1, sub_doc, report, notice, other). */
  docCategories?: string[];
  /** Fields masked for this principal, e.g. ["taxId"]. */
  maskedFields?: string[];
}

export interface Principal {
  userId: string;
  organizationId: string;
  role: Role;
  scopes: Scopes;
  /** For LP roles: the contact this login represents. */
  contactId: string | null;
  mfaVerified: boolean;
  /** Has at least one MFA factor (TOTP or passkey). */
  mfaEnrolled: boolean;
  stepUpAt: Date | null;
  /** Last step-up with a second factor. */
  stepUpMfaAt: Date | null;
}

export function isGpRole(role: Role): boolean {
  return role === "gp_admin" || role === "gp_staff" || role === "gp_readonly";
}

export type Decision =
  | { allow: true }
  | {
      allow: false;
      code:
        | "forbidden"
        | "mfa_required"
        | "mfa_enrollment_required"
        | "step_up_required"
        | "step_up_mfa_required";
    };

export function decide(p: Principal | null, action: Action, now = new Date()): Decision {
  if (!p) return { allow: false, code: "forbidden" };
  // GP roles must have completed MFA in this session (PLT-02 AC).
  if (isGpRole(p.role) && !p.mfaEnrolled) return { allow: false, code: "mfa_enrollment_required" };
  if (isGpRole(p.role) && !p.mfaVerified) return { allow: false, code: "mfa_required" };
  if (!MATRIX[p.role].has(action)) return { allow: false, code: "forbidden" };
  const fresh = (at: Date | null) => at !== null && now.getTime() - at.getTime() <= STEP_UP_MAX_AGE_MS;
  if (STEP_UP_MFA_ACTIONS.has(action)) {
    // LPs may not have a second factor yet; they must set one up first.
    if (!p.mfaEnrolled) return { allow: false, code: "mfa_enrollment_required" };
    if (!fresh(p.stepUpMfaAt)) return { allow: false, code: "step_up_mfa_required" };
  } else if (STEP_UP_ACTIONS.has(action) && !fresh(p.stepUpAt)) {
    return { allow: false, code: "step_up_required" };
  }
  return { allow: true };
}

export function can(p: Principal | null, action: Action, now = new Date()): boolean {
  return decide(p, action, now).allow;
}

export function roleAllows(role: Role, action: Action): boolean {
  return MATRIX[role].has(action);
}

/** Fund-level scope check. No fund scope means all funds. */
export function canAccessFund(p: Principal, fundId: string): boolean {
  return !p.scopes.funds || p.scopes.funds.includes(fundId);
}

export function canAccessOffering(p: Principal, offeringId: string): boolean {
  return !p.scopes.offerings || p.scopes.offerings.includes(offeringId);
}

export function canSeeDocCategory(p: Principal, category: string): boolean {
  if (p.role === "lp_delegate") return (p.scopes.docCategories ?? ["k1"]).includes(category);
  return !p.scopes.docCategories || p.scopes.docCategories.includes(category);
}

export function isFieldMasked(p: Principal, field: string): boolean {
  if (p.role === "gp_readonly" && field === "taxId") return true;
  return p.scopes.maskedFields?.includes(field) ?? false;
}

export class PolicyError extends Error {
  constructor(readonly code: Exclude<Decision, { allow: true }>["code"] | "not_found") {
    super(code);
  }
}

/** Throw unless allowed. Routes call this first. */
export function authorize(p: Principal | null, action: Action, now = new Date()): asserts p is Principal {
  const d = decide(p, action, now);
  if (!d.allow) throw new PolicyError(d.code);
}
