// SPDX-License-Identifier: AGPL-3.0-only
/** PLT-03 AC: a matrix test of roles × actions, plus the step-up and MFA gates. */
import { describe, expect, it } from "vitest";
import {
  ACTIONS,
  ROLES,
  STEP_UP_ACTIONS,
  STEP_UP_MFA_ACTIONS,
  decide,
  isGpRole,
  roleAllows,
  type Principal,
  type Role,
} from "../src/policy/policy";

const principal = (role: Role, extra: Partial<Principal> = {}): Principal => ({
  userId: "u",
  organizationId: "o",
  role,
  scopes: {},
  contactId: null,
  mfaVerified: true,
  mfaEnrolled: true,
  stepUpAt: new Date(),
  stepUpMfaAt: new Date(),
  ...extra,
});

// The expected matrix, written out independently of the implementation.
const EXPECT: Record<Role, (a: string) => boolean> = {
  gp_admin: (a) => !a.startsWith("lp:"),
  gp_staff: (a) =>
    (!a.startsWith("lp:") && a.endsWith(":read")) ||
    [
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
    ].includes(a),
  gp_readonly: (a) => !a.startsWith("lp:") && a.endsWith(":read"),
  lp_investor: (a) => a.startsWith("lp:"),
  lp_delegate: (a) => a === "lp:portal" || a === "lp:tax_documents",
};

describe("role × action matrix", () => {
  for (const role of ROLES) {
    it(role, () => {
      const mismatches = ACTIONS.filter((a) => roleAllows(role, a) !== EXPECT[role](a));
      expect(mismatches).toEqual([]);
    });
  }

  it("a CPA delegate cannot see bank data or sign documents", () => {
    const d = principal("lp_delegate");
    for (const a of ["lp:bank", "lp:sign", "lp:subscribe", "bank:read", "lp:documents"] as const) {
      expect(decide(d, a).allow).toBe(false);
    }
  });

  it("only gp_admin can edit waterfalls or authorize distributions", () => {
    for (const role of ROLES) {
      expect(roleAllows(role, "waterfall:write")).toBe(role === "gp_admin");
      expect(roleAllows(role, "distribution:authorize")).toBe(role === "gp_admin");
    }
  });
});

describe("MFA and step-up gates", () => {
  it("GP roles without MFA enrollment or verification are denied everything", () => {
    for (const role of ROLES.filter(isGpRole)) {
      expect(decide(principal(role, { mfaEnrolled: false, mfaVerified: false }), "contact:read")).toEqual({
        allow: false,
        code: "mfa_enrollment_required",
      });
      expect(decide(principal(role, { mfaVerified: false }), "contact:read")).toEqual({
        allow: false,
        code: "mfa_required",
      });
    }
  });

  it("LP roles do not require MFA", () => {
    expect(
      decide(principal("lp_investor", { mfaEnrolled: false, mfaVerified: false }), "lp:portal").allow,
    ).toBe(true);
  });

  it("money movement and exports require re-auth within 5 minutes", () => {
    const now = new Date("2026-01-01T00:10:00Z");
    const staleAt = new Date("2026-01-01T00:04:59Z");
    const freshAt = new Date("2026-01-01T00:05:01Z");
    const stale = principal("gp_admin", { stepUpAt: staleAt, stepUpMfaAt: staleAt });
    const fresh = principal("gp_admin", { stepUpAt: freshAt, stepUpMfaAt: freshAt });
    for (const a of STEP_UP_ACTIONS) {
      if (!roleAllows("gp_admin", a)) continue;
      const code = STEP_UP_MFA_ACTIONS.has(a) ? "step_up_mfa_required" : "step_up_required";
      expect(decide(stale, a, now)).toEqual({ allow: false, code });
      expect(decide(fresh, a, now).allow).toBe(true);
    }
    expect(STEP_UP_ACTIONS.has("payment:export")).toBe(true);
    expect(STEP_UP_ACTIONS.has("distribution:authorize")).toBe(true);
    expect(STEP_UP_ACTIONS.has("bank:write")).toBe(true);
  });

  it("money movement and bank changes need a second factor; a password step-up is not enough", () => {
    const now = new Date("2026-01-01T00:10:00Z");
    const passwordOnly = principal("gp_admin", {
      stepUpAt: new Date("2026-01-01T00:09:00Z"),
      stepUpMfaAt: new Date("2026-01-01T00:01:00Z"),
    });
    for (const a of [
      "payment:export",
      "distribution:authorize",
      "bank:write",
      "funding_instructions:write",
    ] as const) {
      expect(STEP_UP_MFA_ACTIONS.has(a)).toBe(true);
      expect(decide(passwordOnly, a, now)).toEqual({ allow: false, code: "step_up_mfa_required" });
    }
    // Ordinary exports accept a password step-up.
    expect(decide(passwordOnly, "report:export", now).allow).toBe(true);
    expect(decide(passwordOnly, "audit:export", now).allow).toBe(true);
    // An LP without a second factor must set one up before changing bank details.
    const lp = principal("lp_investor", { mfaEnrolled: false, mfaVerified: false, stepUpMfaAt: null });
    expect(decide(lp, "lp:bank", now)).toEqual({ allow: false, code: "mfa_enrollment_required" });
  });

  it("no principal → forbidden", () => {
    expect(decide(null, "contact:read").allow).toBe(false);
  });
});
