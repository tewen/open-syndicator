/**
 * Typed API client for the Open Syndicator API.
 *
 * The browser always calls same-origin `/api/...`; next.config.ts rewrites that to API_ORIGIN so
 * session cookies stay first-party. All request/response shapes live in this file so they can be
 * adjusted in one place. Money fields are integer cents serialized as strings.
 *
 * This module is browser-only (relative URLs, window navigation).
 */
import type {
  AuthenticationResponseJSON,
  CreationOptionsJSON,
  RegistrationResponseJSON,
  RequestOptionsJSON,
} from "./webauthn";

export const API_BASE = "/api";

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

/** Integer cents serialized as a decimal string, e.g. "1000000" for $10,000.00. */
export type Cents = string;
/** ISO-8601 timestamp string. */
export type IsoDateTime = string;

export interface ApiErrorBody {
  error: { code: string; message: string };
}

export type MembershipRole = "gp_admin" | "gp_staff" | "gp_readonly" | "lp_investor" | "lp_delegate";

export function isGpRole(role: MembershipRole): boolean {
  return role === "gp_admin" || role === "gp_staff" || role === "gp_readonly";
}

/** Tenant branding tokens as the API may send them. Unknown/invalid values are ignored. */
export interface BrandingJSON {
  primaryColor?: string;
  logoUrl?: string;
}

export interface Membership {
  organizationId: string;
  organizationName: string;
  slug: string;
  role: MembershipRole;
  /** Optional: not part of the initial /me contract; used when present. */
  branding?: BrandingJSON;
}

export interface MeResponse {
  user: { id: string; email: string; displayName: string };
  memberships: Membership[];
  activeOrganizationId: string | null;
  mfaVerified: boolean;
}

// Auth
export interface LoginRequest {
  email: string;
  password: string;
}
export interface LoginResponse {
  mfaRequired: boolean;
  mfaEnrollmentRequired: boolean;
}
export interface TotpCodeRequest {
  code: string;
}
export interface OkResponse {
  ok: true;
}
export interface TotpSetupResponse {
  secret: string;
  otpauthUri: string;
}
export interface PasskeyVerifyRequest<R> {
  response: R;
}
export interface StepUpRequest {
  password?: string;
  code?: string;
}
export interface SwitchOrganizationRequest {
  organizationId: string;
}

// Contacts (investor CRM)
export type ContactStatus = "lead" | "prospect" | "investor" | "inactive";
export const CONTACT_STATUSES: readonly ContactStatus[] = ["lead", "prospect", "investor", "inactive"];

export interface Contact {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  status: ContactStatus;
  tags: string[];
  createdAt: IsoDateTime;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ListContactsParams {
  cursor?: string | null;
  limit?: number;
  q?: string;
  status?: ContactStatus | "";
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** True when the client has already started navigating away (e.g. to /login). */
  readonly redirecting: boolean;

  constructor(status: number, code: string, message: string, redirecting = false) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.redirecting = redirecting;
  }
}

export function isApiError(err: unknown): err is ApiError {
  return err instanceof ApiError;
}

/** Message suitable for showing to a user. */
export function errorMessage(err: unknown, fallback = "Something went wrong. Please try again."): string {
  if (isApiError(err)) return err.message || fallback;
  if (err instanceof TypeError) return "Could not reach the server. Check your connection and try again.";
  return fallback;
}

// ---------------------------------------------------------------------------
// Step-up re-authentication hook
// ---------------------------------------------------------------------------

/** Resolves true when the user re-authenticated, false if they cancelled. */
export type StepUpHandler = () => Promise<boolean>;
let stepUpHandler: StepUpHandler | null = null;
let pendingStepUp: Promise<boolean> | null = null;

/** Registered by <StepUpProvider>. Returns an unregister function. */
export function setStepUpHandler(handler: StepUpHandler | null): () => void {
  stepUpHandler = handler;
  return () => {
    if (stepUpHandler === handler) stepUpHandler = null;
  };
}

function requestStepUp(): Promise<boolean> {
  if (!stepUpHandler) return Promise.resolve(false);
  // Coalesce concurrent step-up requests into one dialog.
  pendingStepUp ??= stepUpHandler().finally(() => {
    pendingStepUp = null;
  });
  return pendingStepUp;
}

// ---------------------------------------------------------------------------
// Core fetch wrapper
// ---------------------------------------------------------------------------

type Query = Record<string, string | number | boolean | null | undefined>;

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  query?: Query;
  signal?: AbortSignal;
  /**
   * When false, auth/MFA errors are returned to the caller instead of redirecting. Used by the
   * auth screens themselves (a bad password is a 401 that must be shown, not redirected).
   */
  handleAuth?: boolean;
}

function buildUrl(path: string, query?: Query): string {
  let url = `${API_BASE}${path.startsWith("/") ? path : `/${path}`}`;
  if (query) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      params.set(k, String(v));
    }
    const qs = params.toString();
    if (qs) url += `?${qs}`;
  }
  return url;
}

function currentPathForReturn(): string {
  const { pathname, search } = window.location;
  return pathname + search;
}

function redirectTo(path: string, withReturn: boolean): void {
  const here = currentPathForReturn();
  if (window.location.pathname === path) return;
  const target = withReturn && !here.startsWith("/login") ? `${path}?next=${encodeURIComponent(here)}` : path;
  window.location.assign(target);
}

async function parseError(res: Response): Promise<ApiError> {
  let code = `http_${res.status}`;
  let message = res.statusText || "Request failed.";
  try {
    const body = (await res.json()) as Partial<ApiErrorBody>;
    if (body.error && typeof body.error.code === "string") {
      code = body.error.code;
      message = typeof body.error.message === "string" ? body.error.message : message;
    }
  } catch {
    // Non-JSON error body: keep defaults.
  }
  return new ApiError(res.status, code, message);
}

export async function apiRequest<T>(path: string, opts: RequestOptions = {}, isRetry = false): Promise<T> {
  const { method = opts.body === undefined ? "GET" : "POST", body, query, signal, handleAuth = true } = opts;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(buildUrl(path, query), {
    method,
    headers,
    credentials: "include",
    cache: "no-store",
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });

  if (res.ok) {
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  const err = await parseError(res);

  if (handleAuth) {
    if (res.status === 401) {
      redirectTo("/login", true);
      throw new ApiError(err.status, err.code, err.message, true);
    }
    if (res.status === 403) {
      if (err.code === "mfa_required") {
        redirectTo("/login/mfa", true);
        throw new ApiError(err.status, err.code, err.message, true);
      }
      if (err.code === "mfa_enrollment_required") {
        redirectTo("/setup-mfa", false);
        throw new ApiError(err.status, err.code, err.message, true);
      }
      if (err.code === "step_up_required" && !isRetry) {
        const ok = await requestStepUp();
        if (ok) return apiRequest<T>(path, opts, true);
      }
    }
  }
  throw err;
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

const noAuthRedirect = { handleAuth: false } as const;

export const api = {
  auth: {
    login: (body: LoginRequest) => apiRequest<LoginResponse>("/auth/login", { body, ...noAuthRedirect }),
    verifyTotp: (body: TotpCodeRequest) =>
      apiRequest<OkResponse>("/auth/mfa/totp", { body, ...noAuthRedirect }),
    passkeyLoginOptions: () =>
      apiRequest<RequestOptionsJSON>("/auth/passkeys/login/options", { method: "POST", ...noAuthRedirect }),
    passkeyLoginVerify: (body: PasskeyVerifyRequest<AuthenticationResponseJSON>) =>
      apiRequest<OkResponse>("/auth/passkeys/login/verify", { body, ...noAuthRedirect }),
    totpSetup: () => apiRequest<TotpSetupResponse>("/auth/totp/setup", { method: "POST", ...noAuthRedirect }),
    totpEnable: (body: TotpCodeRequest) =>
      apiRequest<OkResponse>("/auth/totp/enable", { body, ...noAuthRedirect }),
    passkeyRegisterOptions: () =>
      apiRequest<CreationOptionsJSON>("/auth/passkeys/register/options", {
        method: "POST",
        ...noAuthRedirect,
      }),
    passkeyRegisterVerify: (body: PasskeyVerifyRequest<RegistrationResponseJSON>) =>
      apiRequest<OkResponse>("/auth/passkeys/register/verify", { body, ...noAuthRedirect }),
    stepUp: (body: StepUpRequest) => apiRequest<OkResponse>("/auth/step-up", { body, ...noAuthRedirect }),
    logout: () => apiRequest<void>("/auth/logout", { method: "POST", ...noAuthRedirect }),
  },
  me: (signal?: AbortSignal) => apiRequest<MeResponse>("/me", signal ? { signal } : {}),
  session: {
    switchOrganization: (body: SwitchOrganizationRequest) =>
      apiRequest<OkResponse | void>("/session/organization", { body }),
  },
  contacts: {
    list: (params: ListContactsParams = {}, signal?: AbortSignal) =>
      apiRequest<Page<Contact>>("/v1/contacts", {
        query: {
          cursor: params.cursor ?? undefined,
          limit: params.limit,
          q: params.q,
          status: params.status,
        },
        ...(signal ? { signal } : {}),
      }),
  },
};

/** Only allow same-site relative return paths (prevents open redirects via ?next=). */
export function safeNextPath(next: string | null | undefined, fallback: string): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  return next;
}
