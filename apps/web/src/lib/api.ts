// SPDX-License-Identifier: AGPL-3.0-only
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
  mfaEnrolled?: boolean;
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

/**
 * Resolves true when the user re-authenticated, false if they cancelled.
 * `mfa`: the action needs a second factor (authenticator code or passkey); the password won't do.
 */
export type StepUpHandler = (opts: { mfa: boolean }) => Promise<boolean>;
let stepUpHandler: StepUpHandler | null = null;
let pendingStepUp: Promise<boolean> | null = null;

/** Registered by <StepUpProvider>. Returns an unregister function. */
export function setStepUpHandler(handler: StepUpHandler | null): () => void {
  stepUpHandler = handler;
  return () => {
    if (stepUpHandler === handler) stepUpHandler = null;
  };
}

function requestStepUp(mfa: boolean): Promise<boolean> {
  if (!stepUpHandler) return Promise.resolve(false);
  // Coalesce concurrent step-up requests into one dialog.
  pendingStepUp ??= stepUpHandler({ mfa }).finally(() => {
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
  /** Non-2xx statuses whose JSON body is a normal result, not an error (e.g. 422 import plans). */
  acceptStatuses?: readonly number[];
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

/**
 * Sends a request and applies the auth/MFA/step-up policy. Returns the successful Response (or one
 * whose status is in acceptStatuses); throws ApiError otherwise.
 */
async function send(path: string, opts: RequestOptions, accept: string, isRetry = false): Promise<Response> {
  const { method = opts.body === undefined ? "GET" : "POST", body, query, signal, handleAuth = true } = opts;
  const headers: Record<string, string> = { Accept: accept };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(buildUrl(path, query), {
    method,
    headers,
    credentials: "include",
    cache: "no-store",
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });

  if (res.ok || opts.acceptStatuses?.includes(res.status)) return res;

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
      if ((err.code === "step_up_required" || err.code === "step_up_mfa_required") && !isRetry) {
        const ok = await requestStepUp(err.code === "step_up_mfa_required");
        if (ok) return send(path, opts, accept, true);
      }
    }
  }
  throw err;
}

export async function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await send(path, opts, "application/json");
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export interface DownloadedFile {
  blob: Blob;
  filename: string;
}

/** Fetches a file response (CSV, NACHA, ...) with the same auth and step-up handling. */
export async function apiFile(
  path: string,
  opts: RequestOptions = {},
  fallbackName = "download",
): Promise<DownloadedFile> {
  const res = await send(path, opts, "*/*");
  const disposition = res.headers.get("content-disposition") ?? "";
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const filename = match?.[1] ? decodeURIComponent(match[1]) : fallbackName;
  return { blob: await res.blob(), filename };
}

/** Saves a downloaded file through a temporary object URL. */
export function saveFile({ blob, filename }: DownloadedFile): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// Phase 1 domain types. Money fields are integer cents as strings; rates and percentages are
// decimal strings (e.g. "0.08"). Dates are ISO "YYYY-MM-DD"; timestamps ISO-8601.
// ---------------------------------------------------------------------------

export type IsoDate = string;
/** Decimal number serialized as a string, e.g. "0.385432" or "1.3828". */
export type DecimalString = string;

// Funds and cap table
export type FundStructure = "syndication" | "fund" | "spv" | "fund_of_funds";
export interface Fund {
  id: string;
  name: string;
  structure: FundStructure;
  currency: string;
  closeDate: IsoDate | null;
  createdAt: IsoDateTime;
}
export interface CreateFundRequest {
  name: string;
  structure?: FundStructure;
  currency?: string;
  closeDate?: IsoDate | null;
}
export interface CreateClassRequest {
  name: string;
  unitPriceCents: Cents;
  classOwnershipPct: DecimalString;
  prefRate?: DecimalString | null;
  priority?: number;
}
export interface CapTableClass {
  id: string;
  name: string;
  classOwnershipPct: DecimalString;
  unitPriceCents: Cents;
}
export interface CapTablePosition {
  id: string;
  classId: string;
  entityId: string;
  legalName: string;
  units: DecimalString;
  commitmentCents: Cents;
  contributedCents: Cents;
  unfundedCents: Cents;
  effectiveDate: IsoDate;
  classShare: DecimalString;
  projectPct: DecimalString;
  projectPctDisplay: string;
}
export interface CapTable {
  fund: { id: string; name: string };
  classes: CapTableClass[];
  positions: CapTablePosition[];
  totals: { commitmentCents: Cents; contributedCents: Cents; unfundedCents: Cents };
  reconciles: boolean;
}

// Capital calls
export type CapitalCallMode = "pct_of_unfunded" | "fixed_amount";
export type CapitalCallStatus = "draft" | "active" | "closed";
export interface CapitalCallLine {
  id: string;
  positionId: string;
  legalName: string;
  amountCents: Cents;
  paidCents: Cents;
  status: string;
}
/** A payment received on a call. status "error" means the bank returned it. */
export interface CapitalCallPayment {
  id: string;
  lineId: string;
  amountCents: Cents;
  method: PaymentMethod;
  reference: string | null;
  receivedOn: IsoDate | null;
  status: string;
  returnCode: string | null;
  failureReason: string | null;
  returnedOn: IsoDate | null;
}
export interface CapitalCall {
  id: string;
  fundId: string;
  mode: CapitalCallMode;
  pct: DecimalString | null;
  totalCents: Cents;
  paidCents: Cents;
  dueDate: IsoDate;
  status: CapitalCallStatus;
  activatedQuietly: boolean;
  lines: CapitalCallLine[];
  payments: CapitalCallPayment[];
}
export type CreateCapitalCallRequest =
  | { mode: "fixed_amount"; totalCents: Cents; dueDate: IsoDate }
  | { mode: "pct_of_unfunded"; pct: DecimalString; dueDate: IsoDate };
export type PaymentMethod = "wire" | "ach" | "check" | "manual";
export interface RecordPaymentRequest {
  amountCents: Cents;
  date: IsoDate;
  method: PaymentMethod;
  reference?: string;
}

/** A failed or returned ACH payment. At least one of returnCode and reason is required. */
export interface PaymentReturnRequest {
  returnCode?: string;
  reason?: string;
  returnedOn: IsoDate;
}

// Waterfalls and distributions
export type TierType =
  | "return_of_capital"
  | "preferred_return"
  | "catch_up"
  | "split"
  | "irr_hurdle"
  | "multiple_hurdle"
  | "pro_rata"
  | "mgmt_fee"
  | "custom";
export interface WaterfallTier {
  id: string;
  type: TierType;
  classes: string[];
  gpShare?: DecimalString;
  rate?: DecimalString;
  compounding?: "none" | "monthly" | "quarterly" | "annual";
  compoundingAnchor?: "anniversary" | "calendar";
  dayCount?: "act365" | "act360" | "30_360" | "actact";
  startDate?: IsoDate;
  allocationMode?: "individual" | "pro_rata";
  weightBy?: "contributed" | "units";
  targetGpShare?: DecimalString;
  feeCents?: Cents;
  feeFromDate?: IsoDate;
  capCents?: Cents;
  classSplit?: Record<string, DecimalString>;
}
export interface WaterfallPlan {
  id: string;
  version: number;
  name: string;
  tiers: WaterfallTier[];
  usedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}
export type DistributionStatus =
  "draft" | "confirmed" | "authorized" | "sending" | "partially_failed" | "completed" | "cancelled";
export type DistributionClassification = "operating" | "capital_event" | "other";
export interface DistributionLine {
  id: string;
  positionId: string | null;
  participant: string;
  legalName: string | null;
  tierId: string;
  kind: string;
  amountCents: Cents;
  deductionCents: Cents;
  netCents: Cents;
  overrideReason: string | null;
  /** "error": the last payment was returned and the line needs paying again. */
  paymentStatus: string | null;
  paymentMethod?: PaymentMethod | null;
  returnCode?: string | null;
  failureReason?: string | null;
  returnedOn?: IsoDate | null;
  entityId: string | null;
}
/** Bank details confirmed for one distribution; nothing is kept on file between distributions. */
export interface BankDetailsStatus {
  /** not_needed: not paid by ACH. needed: not entered yet. confirmed: entered. erased: paid. */
  state: "not_needed" | "needed" | "confirmed" | "erased";
  routingNumber: string | null;
  accountLast4: string | null;
  accountType: "checking" | "savings" | null;
  /** null when there's no earlier distribution to compare with. */
  matchesPrevious: boolean | null;
  confirmedAs: "investor" | "sponsor" | null;
  confirmedAt: IsoDateTime | null;
  /** A new or changed account can't be paid before this. */
  usableAfter: IsoDateTime | null;
}
export interface DistributionBankDetails extends BankDetailsStatus {
  entityId: string;
  legalName: string;
  distributionMethod: "ach" | "check" | "wire" | "manual";
  unpaidCents: Cents;
}
export interface BankDetailsInput {
  routingNumber: string;
  accountNumber: string;
  accountType: "checking" | "savings";
}
export interface LpBankDetailsItem {
  distributionId: string;
  fundName: string;
  distributionDate: IsoDate;
  entityId: string;
  entityName: string;
  amountCents: Cents;
  bankDetails: BankDetailsStatus;
}
export interface Distribution {
  id: string;
  fundId: string;
  planId: string;
  date: IsoDate;
  totalCents: Cents;
  status: DistributionStatus;
  classification: DistributionClassification;
  linesTotalCents: Cents;
  byTier: Record<string, { lpCents: Cents; gpCents: Cents }>;
  lines: DistributionLine[];
  bankDetailsRequestedAt: IsoDateTime | null;
  bankDetails: DistributionBankDetails[];
}
export interface CreateDistributionRequest {
  planId: string;
  date: IsoDate;
  amountCents: Cents | "clear_hurdles";
  classification?: DistributionClassification;
  priorGpProfitCents?: Cents;
}
export interface MarkPaidRequest {
  lineIds?: string[];
  method: "ach" | "check" | "wire" | "manual";
  checkNumbers?: Record<string, string>;
  status?: "success" | "mailed" | "manual" | "pending";
}
/** Originator details saved once per organization (GET/PUT /v1/settings/nacha). */
export interface NachaSettings {
  immediateDestination: string;
  immediateDestinationName: string;
  immediateOrigin: string;
  immediateOriginName: string;
  companyName: string;
  companyIdentification: string;
  originatingDfiId: string;
  secCode?: "PPD" | "CCD";
}
/** Fields left out default to the saved NACHA settings. */
export interface NachaExportRequest extends Partial<NachaSettings> {
  effectiveEntryDate: IsoDate;
}

// Documents
export type DocumentScope = "org" | "fund" | "offering" | "entity" | "position";
export type DocumentCategory = "k1" | "sub_doc" | "report" | "notice" | "other";
export interface DocumentItem {
  id: string;
  scope: DocumentScope;
  scopeId: string | null;
  category: DocumentCategory;
  title: string;
  taxYear: number | null;
  contentType: string;
  sizeBytes: string | null;
  sha256: string;
  scanStatus: "pending" | "clean" | "infected" | "rejected" | string;
  reviewStatus: string;
  publishedAt: IsoDateTime | null;
  supersededBy: string | null;
  fundId: string | null;
  createdAt: IsoDateTime;
}
export interface UploadUrlRequest {
  scope: DocumentScope;
  scopeId?: string | null;
  category: DocumentCategory;
  title: string;
  taxYear?: number | null;
  contentType: "application/pdf";
  sizeBytes: number;
  sha256: string;
}
export interface UploadUrlResponse {
  documentId: string;
  uploadUrl: string;
  expiresInSeconds: number;
}
export interface SignedUrl {
  url: string;
  expiresInSeconds: number;
}
export interface LpDocumentsResponse {
  items: DocumentItem[];
  /** K-1s grouped by tax year ("2025": [...]). */
  taxCenter: Record<string, DocumentItem[]>;
}

// K-1 batches
export type K1FormType = "k1" | "1099" | "t5013";
export interface K1Candidate {
  entityId: string;
  confidence: number;
  reason: "tax_id" | "name" | "masked_tax_id+name" | "filename";
}
export interface K1BatchItem {
  id: string;
  filename: string;
  matchStatus: "matched" | "resolved" | "ambiguous" | "unmatched" | "skipped" | "rejected";
  entityId: string | null;
  legalName: string | null;
  candidates: K1Candidate[] | null;
  documentId: string | null;
}
export interface K1Batch {
  batch: {
    id: string;
    fundId: string;
    taxYear: number;
    formType: K1FormType;
    status: "awaiting_upload" | "queued" | "processing" | "review" | "published" | "failed";
    progressDone: number | null;
    progressTotal: number | null;
    error: string | null;
    createdAt: IsoDateTime;
  };
  matched: K1BatchItem[];
  ambiguous: K1BatchItem[];
  unmatched: K1BatchItem[];
  skipped: K1BatchItem[];
}

// Imports
export type ImportKind = "contacts" | "positions" | "ledger";
export const IMPORT_FIELDS: Record<ImportKind, { fields: readonly string[]; required: readonly string[] }> = {
  contacts: {
    fields: [
      "first_name",
      "last_name",
      "email",
      "phone",
      "tags",
      "status",
      "source",
      "relationship_started_at",
      "relationship_notes",
    ],
    required: ["first_name", "last_name"],
  },
  positions: {
    fields: [
      "email",
      "first_name",
      "last_name",
      "entity_name",
      "entity_type",
      "tax_id",
      "fund",
      "class",
      "commitment",
      "contributed",
      "effective_date",
    ],
    required: [
      "email",
      "first_name",
      "last_name",
      "entity_name",
      "fund",
      "class",
      "commitment",
      "effective_date",
    ],
  },
  ledger: {
    fields: ["email", "entity_name", "tax_id", "fund", "class", "type", "date", "amount", "method", "memo"],
    // class is required except for gp_promote rows (checked by the API per row).
    required: ["fund", "type", "date", "amount"],
  },
};
export interface ImportRowError {
  row: number;
  field: string | null;
  message: string;
}
export interface ImportPlan {
  batchId: string;
  status: "dry_run" | "committed" | "rejected";
  alreadyImported?: boolean;
  rows: number;
  create: { contacts: number; entities: number; positions: number; ledger: number; gpPromote?: number };
  existing: { contacts: number; entities: number };
  /** Present on newer imports; older history rows don't have it. */
  update?: { contacts: number };
  /** Per-contact changes (first 500), when updating existing contacts. */
  changes?: ImportContactChange[];
  errors: ImportRowError[];
  warnings: string[];
}
export type ImportFieldValue = string | string[] | null;
export interface ImportContactChange {
  row: number;
  email: string;
  fields: Record<string, { from: ImportFieldValue; to: ImportFieldValue }>;
}
export interface ImportRequest {
  kind: ImportKind;
  csv: string;
  /** canonical field -> header in the file */
  mapping?: Record<string, string>;
  dryRun: boolean;
  /** Contacts only: change existing contacts (matched by email) to match the file. */
  updateExisting?: boolean;
}
export interface ImportBatch {
  id: string;
  kind: ImportKind;
  dryRun: boolean;
  status: string;
  summary: Omit<ImportPlan, "batchId" | "status"> | null;
  rolledBackAt: IsoDateTime | null;
  createdAt: IsoDateTime;
}

// Communications
export interface Audience {
  funds?: string[];
  offerings?: string[];
  tags?: string[];
  statuses?: ContactStatus[];
}
export interface CommunicationInput {
  subject: string;
  bodyMarkdown: string;
  audience: Audience;
  isMarketing?: boolean;
  cc?: string[];
  bcc?: string[];
}
export interface Communication extends Required<CommunicationInput> {
  id: string;
  scheduledFor: IsoDateTime | null;
  sentAt: IsoDateTime | null;
  cancelledAt: IsoDateTime | null;
  status: "draft" | "scheduled" | "sent" | "cancelled";
  createdAt: IsoDateTime;
  stats?: { recipients: number; opened: number; clicked: number };
}
export interface CommunicationRecipient {
  contactId: string;
  firstName: string;
  lastName: string;
  email: string;
  deliveredAt: IsoDateTime | null;
  openedAt: IsoDateTime | null;
  openCount: number;
  clickedAt: IsoDateTime | null;
  clickCount: number;
}
export interface LpUpdateSummary {
  id: string;
  subject: string;
  sentAt: IsoDateTime;
}
export interface LpUpdate extends LpUpdateSummary {
  bodyMarkdown: string;
}

// Offerings
export type OfferingStatus = "draft" | "private" | "published" | "closed";
export interface OfferingStats {
  softCommittedCents: Cents;
  softCommitCount: number;
  hardCommittedCents: Cents;
  softConversionRate: DecimalString | null;
}
/** How investors pay a capital call. Keys are field names such as bankName and payableTo. */
export interface FundingInstructions {
  wire?: Record<string, string>;
  check?: Record<string, string>;
  achEnabled?: boolean;
}
export interface Offering {
  id: string;
  fundId: string;
  slug: string;
  name: string;
  summary: string | null;
  bodyMarkdown: string | null;
  keyTerms: Record<string, string>;
  exemption: "506b" | "506c";
  status: OfferingStatus;
  minInvestmentCents: Cents | null;
  targetRaiseCents: Cents | null;
  softCommitLimitCents: Cents | null;
  visibility: { tags?: string[] };
  fundingInstructions?: FundingInstructions;
  stats?: OfferingStats;
}
export interface OfferingInput {
  fundId: string;
  slug: string;
  name: string;
  summary?: string | null;
  bodyMarkdown?: string | null;
  keyTerms?: Record<string, string>;
  exemption?: "506b" | "506c";
  status?: OfferingStatus;
  minInvestmentCents?: Cents | null;
  targetRaiseCents?: Cents | null;
  softCommitLimitCents?: Cents | null;
}
export interface OfferingPipelineRow {
  contactId: string;
  firstName: string;
  lastName: string;
  email: string | null;
  stage: "lead" | "approved" | "declined";
  approvedAt: IsoDateTime | null;
}

// LP portal
export interface LpHolding {
  positionId: string;
  fundId: string;
  fundName: string;
  className: string;
  entityId: string;
  entityName: string;
  units: DecimalString;
  commitmentCents: Cents;
  contributedCents: Cents;
  distributedCents: Cents;
  navCents: Cents | null;
  navAsOf: IsoDate | null;
  projectPct: DecimalString;
}
export interface LpTotals {
  contributedCents: Cents;
  distributedCents: Cents;
  currentValueCents: Cents;
  irr: DecimalString | null;
  equityMultiple: DecimalString | null;
  dpi: DecimalString | null;
  rvpi: DecimalString | null;
  tvpi: DecimalString | null;
}
export interface LpDashboard {
  /** True for CPA/advisor delegates, who see tax documents only. */
  delegate?: boolean;
  totals: LpTotals | null;
  holdings: LpHolding[];
}
export interface LpTransaction {
  date: IsoDate;
  type: "contribution" | "return_of_capital" | "pref_paid" | "profit" | string;
  fundName: string;
  entityName: string;
  amountCents: Cents;
  method: string | null;
  /** The bank returned the payment; this entry (a negative amount) takes it back out. */
  returned?: boolean;
}
export interface LpCapitalCall {
  id: string;
  fundName: string;
  entityName: string;
  dueDate: IsoDate;
  amountCents: Cents;
  paidCents: Cents;
  outstandingCents: Cents;
  /** null when nothing is owed, or the sponsor hasn't published instructions. */
  paymentInstructions: {
    wire: Record<string, string> | null;
    check: Record<string, string> | null;
    achEnabled: boolean;
  } | null;
}

// ---------------------------------------------------------------------------
// Endpoints, grouped so each page only bundles the groups it uses.
// ---------------------------------------------------------------------------

const noAuthRedirect = { handleAuth: false } as const;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
const enc = encodeURIComponent;

export const authApi = {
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
    apiRequest<CreationOptionsJSON>("/auth/passkeys/register/options", { method: "POST", ...noAuthRedirect }),
  passkeyRegisterVerify: (body: PasskeyVerifyRequest<RegistrationResponseJSON>) =>
    apiRequest<OkResponse>("/auth/passkeys/register/verify", { body, ...noAuthRedirect }),
  stepUp: (body: StepUpRequest) => apiRequest<OkResponse>("/auth/step-up", { body, ...noAuthRedirect }),
  forgotPassword: (email: string) =>
    apiRequest<OkResponse>("/auth/password/forgot", { body: { email }, ...noAuthRedirect }),
  resetPassword: (body: { token: string; password: string }) =>
    apiRequest<OkResponse>("/auth/password/reset", { body, ...noAuthRedirect }),
  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    apiRequest<OkResponse>("/auth/password/change", { body }),
  logout: () => apiRequest<void>("/auth/logout", { method: "POST", ...noAuthRedirect }),
};

export const sessionApi = {
  me: (signal?: AbortSignal) => apiRequest<MeResponse>("/me", sig(signal)),
  switchOrganization: (body: SwitchOrganizationRequest) =>
    apiRequest<OkResponse | void>("/session/organization", { body }),
};

export interface OrganizationAccount {
  id: string;
  name: string;
  slug: string;
  createdAt: IsoDateTime;
  adminEmails: string[];
}
export interface CreateOrganizationRequest {
  organizationName: string;
  organizationSlug: string;
  adminEmail: string;
  adminName: string;
}
/** The server operator's console (/admin). It has its own sign-in, so errors never redirect to /login. */
export const superAdminApi = {
  login: (body: { username: string; password: string }) =>
    apiRequest<OkResponse>("/super-admin/login", { body, ...noAuthRedirect }),
  logout: () => apiRequest<OkResponse>("/super-admin/logout", { method: "POST", ...noAuthRedirect }),
  organizations: () =>
    apiRequest<{ items: OrganizationAccount[] }>("/super-admin/organizations", noAuthRedirect),
  createOrganization: (body: CreateOrganizationRequest) =>
    apiRequest<{ organizationId: string; existingUser: boolean }>("/super-admin/organizations", {
      body,
      ...noAuthRedirect,
    }),
};

export const contactsApi = {
  list: (params: ListContactsParams = {}, signal?: AbortSignal) =>
    apiRequest<Page<Contact>>("/v1/contacts", {
      query: { cursor: params.cursor ?? undefined, limit: params.limit, q: params.q, status: params.status },
      ...sig(signal),
    }),
};

export const fundsApi = {
  list: (signal?: AbortSignal) => apiRequest<{ items: Fund[] }>("/v1/funds", sig(signal)),
  create: (body: CreateFundRequest) => apiRequest<{ fund: Fund }>("/v1/funds", { body }),
  createClass: (fundId: string, body: CreateClassRequest) =>
    apiRequest<{ class: unknown }>(`/v1/funds/${enc(fundId)}/classes`, { body }),
  capTable: (fundId: string, signal?: AbortSignal) =>
    apiRequest<CapTable>(`/v1/funds/${enc(fundId)}/cap-table`, sig(signal)),
};

export const capitalCallsApi = {
  listForFund: (fundId: string, signal?: AbortSignal) =>
    apiRequest<{ items: CapitalCall[] }>(`/v1/funds/${enc(fundId)}/capital-calls`, sig(signal)),
  create: (fundId: string, body: CreateCapitalCallRequest) =>
    apiRequest<{ capitalCall: CapitalCall }>(`/v1/funds/${enc(fundId)}/capital-calls`, { body }),
  get: (id: string, signal?: AbortSignal) =>
    apiRequest<{ capitalCall: CapitalCall }>(`/v1/capital-calls/${enc(id)}`, sig(signal)),
  editLine: (id: string, lineId: string, body: { amountCents: Cents; reason: string }) =>
    apiRequest<{ capitalCall: CapitalCall }>(`/v1/capital-calls/${enc(id)}/lines/${enc(lineId)}`, {
      method: "PATCH",
      body,
    }),
  activate: (id: string, quiet: boolean) =>
    apiRequest<{ capitalCall: CapitalCall; noticesQueued: number }>(`/v1/capital-calls/${enc(id)}/activate`, {
      body: { quiet },
    }),
  remind: (id: string) =>
    apiRequest<{ remindersQueued: number }>(`/v1/capital-calls/${enc(id)}/remind`, { method: "POST" }),
  recordPayment: (id: string, lineId: string, body: RecordPaymentRequest) =>
    apiRequest<{ capitalCall: CapitalCall }>(`/v1/capital-calls/${enc(id)}/lines/${enc(lineId)}/payments`, {
      body,
    }),
  returnPayment: (id: string, paymentId: string, body: PaymentReturnRequest) =>
    apiRequest<{ capitalCall: CapitalCall }>(
      `/v1/capital-calls/${enc(id)}/payments/${enc(paymentId)}/return`,
      { body },
    ),
  close: (id: string) => apiRequest<OkResponse>(`/v1/capital-calls/${enc(id)}/close`, { method: "POST" }),
  remove: (id: string) => apiRequest<OkResponse>(`/v1/capital-calls/${enc(id)}`, { method: "DELETE" }),
};

export type GpRole = "gp_admin" | "gp_staff" | "gp_readonly";
export interface OrganizationSettings {
  id: string;
  name: string;
  slug: string;
  branding: { primaryColor: string | null; logoUrl: string | null };
  dualControlDistributions: boolean;
  requireDocumentReview: boolean;
  mfaRequired: boolean;
}
export interface OrganizationUpdate {
  name?: string;
  /** null clears a token. */
  branding?: { primaryColor?: string | null; logoUrl?: string | null };
}
export interface SafeguardsUpdate {
  dualControlDistributions?: boolean;
  requireDocumentReview?: boolean;
}
export interface TeamMember {
  id: string;
  userId: string;
  email: string;
  displayName: string | null;
  role: GpRole;
  createdAt: IsoDateTime;
  disabledAt: IsoDateTime | null;
  mfaEnrolled: boolean;
}
export interface TeamInvitation {
  id: string;
  email: string;
  role: GpRole;
  createdAt: IsoDateTime;
  expiresAt: IsoDateTime;
}

export const settingsApi = {
  nacha: (signal?: AbortSignal) =>
    apiRequest<{ settings: NachaSettings | null }>("/v1/settings/nacha", sig(signal)),
  saveNacha: (body: NachaSettings) =>
    apiRequest<{ settings: NachaSettings }>("/v1/settings/nacha", { method: "PUT", body }),
  organization: (signal?: AbortSignal) =>
    apiRequest<{ organization: OrganizationSettings }>("/v1/settings/organization", sig(signal)),
  updateOrganization: (body: OrganizationUpdate) =>
    apiRequest<{ organization: OrganizationSettings }>("/v1/settings/organization", {
      method: "PATCH",
      body,
    }),
  updateSafeguards: (body: SafeguardsUpdate) =>
    apiRequest<{ organization: OrganizationSettings }>("/v1/settings/security", { method: "PATCH", body }),
  team: (signal?: AbortSignal) =>
    apiRequest<{ members: TeamMember[]; invitations: TeamInvitation[] }>("/v1/settings/members", sig(signal)),
  updateMember: (id: string, body: { role?: GpRole; disabled?: boolean }) =>
    apiRequest<{ ok: true }>(`/v1/settings/members/${enc(id)}`, { method: "PATCH", body }),
  invite: (body: { email: string; role: GpRole }) =>
    apiRequest<{ invitationId: string }>("/v1/invitations", { method: "POST", body }),
  revokeInvitation: (id: string) =>
    apiRequest<{ ok: true }>(`/v1/settings/invitations/${enc(id)}`, { method: "DELETE" }),
};

export const distributionsApi = {
  plans: (fundId: string, signal?: AbortSignal) =>
    apiRequest<{ items: WaterfallPlan[] }>(`/v1/funds/${enc(fundId)}/waterfall-plans`, sig(signal)),
  createPlan: (fundId: string, body: { name: string; tiers: WaterfallTier[] }) =>
    apiRequest<{ plan: { id: string; version: number } }>(`/v1/funds/${enc(fundId)}/waterfall-plans`, {
      body,
    }),
  /** Lists a fund's distributions. 404/405 (an older API) is treated as "not available". */
  listForFund: async (
    fundId: string,
    signal?: AbortSignal,
  ): Promise<{ items: Distribution[]; unsupported?: true }> => {
    try {
      return await apiRequest<{ items: Distribution[] }>(
        `/v1/funds/${enc(fundId)}/distributions`,
        sig(signal),
      );
    } catch (err) {
      if (isApiError(err) && (err.status === 404 || err.status === 405))
        return { items: [], unsupported: true };
      throw err;
    }
  },
  create: (fundId: string, body: CreateDistributionRequest) =>
    apiRequest<{ distribution: Distribution }>(`/v1/funds/${enc(fundId)}/distributions`, { body }),
  get: (id: string, signal?: AbortSignal) =>
    apiRequest<{ distribution: Distribution }>(`/v1/distributions/${enc(id)}`, sig(signal)),
  editLine: (
    id: string,
    lineId: string,
    body: { amountCents?: Cents; deductionCents?: Cents; reason: string },
  ) =>
    apiRequest<{ distribution: Distribution }>(`/v1/distributions/${enc(id)}/lines/${enc(lineId)}`, {
      method: "PATCH",
      body,
    }),
  confirm: (id: string) =>
    apiRequest<{ distribution: Distribution }>(`/v1/distributions/${enc(id)}/confirm`, { method: "POST" }),
  authorize: (id: string, note?: string) =>
    apiRequest<{ distribution: Distribution }>(`/v1/distributions/${enc(id)}/authorize`, {
      body: note ? { note } : {},
    }),
  requestBankDetails: (id: string) =>
    apiRequest<{ investors: number; emails: number }>(`/v1/distributions/${enc(id)}/bank-details/request`, {
      method: "POST",
    }),
  enterBankDetails: (id: string, entityId: string, body: BankDetailsInput) =>
    apiRequest<{ usableAfter: IsoDateTime }>(
      `/v1/distributions/${enc(id)}/entities/${enc(entityId)}/bank-details`,
      { method: "PUT", body },
    ),
  markPaid: (id: string, body: MarkPaidRequest) =>
    apiRequest<{ distribution: Distribution }>(`/v1/distributions/${enc(id)}/mark-paid`, { body }),
  returnPayment: (id: string, entityId: string, body: PaymentReturnRequest) =>
    apiRequest<{ distribution: Distribution }>(
      `/v1/distributions/${enc(id)}/entities/${enc(entityId)}/payment-return`,
      { body },
    ),
  exportNacha: (id: string, body: NachaExportRequest) =>
    apiFile(`/v1/distributions/${enc(id)}/exports/nacha`, { body }, `distribution-${id}.ach`),
  exportPositivePay: (id: string, issuingAccountNumber: string) =>
    apiFile(
      `/v1/distributions/${enc(id)}/exports/positive-pay`,
      { body: { issuingAccountNumber } },
      "positive-pay.csv",
    ),
  exportRegister: (id: string) =>
    apiFile(`/v1/distributions/${enc(id)}/exports/register`, { method: "POST" }, "payment-register.csv"),
};

export const documentsApi = {
  list: (
    q: {
      scope?: DocumentScope;
      scopeId?: string;
      category?: DocumentCategory | "";
      taxYear?: number | "";
    } = {},
    signal?: AbortSignal,
  ) => apiRequest<{ items: DocumentItem[] }>("/v1/documents", { query: q, ...sig(signal) }),
  uploadUrl: (body: UploadUrlRequest) => apiRequest<UploadUrlResponse>("/v1/documents/upload-url", { body }),
  complete: (id: string) =>
    apiRequest<{ scanStatus: string }>(`/v1/documents/${enc(id)}/complete`, { method: "POST" }),
  publish: (id: string, notify: boolean) =>
    apiRequest<{ ok: true; notified: number }>(`/v1/documents/${enc(id)}/publish`, { body: { notify } }),
  approve: (id: string) => apiRequest<OkResponse>(`/v1/documents/${enc(id)}/approve`, { method: "POST" }),
  download: (id: string) => apiRequest<SignedUrl>(`/v1/documents/${enc(id)}/download`, { method: "POST" }),
};

export const k1Api = {
  create: (body: { fundId: string; taxYear: number; formType?: K1FormType }) =>
    apiRequest<{ batchId: string; uploadUrl: string; expiresInSeconds: number }>("/v1/k1-batches", { body }),
  process: (id: string) =>
    apiRequest<{ status: string }>(`/v1/k1-batches/${enc(id)}/process`, { method: "POST" }),
  get: (id: string, signal?: AbortSignal) => apiRequest<K1Batch>(`/v1/k1-batches/${enc(id)}`, sig(signal)),
  resolve: (id: string, itemId: string, entityId: string | null) =>
    apiRequest<OkResponse>(`/v1/k1-batches/${enc(id)}/items/${enc(itemId)}/resolve`, { body: { entityId } }),
  publish: (id: string) =>
    apiRequest<{ published: number; superseded: number }>(`/v1/k1-batches/${enc(id)}/publish`, {
      method: "POST",
    }),
};

export const importsApi = {
  /** A rejected commit (row errors) comes back as 422 with the plan body, so it is not thrown. */
  run: (body: ImportRequest) => apiRequest<ImportPlan>("/v1/imports", { body, acceptStatuses: [422] }),
  history: (signal?: AbortSignal) => apiRequest<{ items: ImportBatch[] }>("/v1/imports", sig(signal)),
  rollback: (id: string) =>
    apiRequest<{ rolledBack: Record<string, number> }>(`/v1/imports/${enc(id)}/rollback`, { method: "POST" }),
};

export const communicationsApi = {
  list: (signal?: AbortSignal) => apiRequest<{ items: Communication[] }>("/v1/communications", sig(signal)),
  get: (id: string, signal?: AbortSignal) =>
    apiRequest<{ communication: Communication; recipients: CommunicationRecipient[] }>(
      `/v1/communications/${enc(id)}`,
      sig(signal),
    ),
  create: (body: CommunicationInput) =>
    apiRequest<{ communication: Communication }>("/v1/communications", { body }),
  update: (id: string, body: Partial<CommunicationInput>) =>
    apiRequest<{ communication: Communication }>(`/v1/communications/${enc(id)}`, { method: "PATCH", body }),
  previewAudience: (id: string) =>
    apiRequest<{ count: number; sample: string[] }>(`/v1/communications/${enc(id)}/audience-preview`, {
      method: "POST",
    }),
  send: (id: string, scheduledFor?: IsoDateTime) =>
    apiRequest<{ recipients: number; scheduledFor: IsoDateTime }>(`/v1/communications/${enc(id)}/send`, {
      body: scheduledFor ? { scheduledFor } : {},
    }),
  cancel: (id: string) =>
    apiRequest<{ cancelled: true; emailsRemoved: number }>(`/v1/communications/${enc(id)}/cancel`, {
      method: "POST",
    }),
};

export const offeringsApi = {
  list: (signal?: AbortSignal) => apiRequest<{ items: Offering[] }>("/v1/offerings", sig(signal)),
  get: (id: string, signal?: AbortSignal) =>
    apiRequest<{ offering: Offering; stats: OfferingStats; pipeline: OfferingPipelineRow[] }>(
      `/v1/offerings/${enc(id)}`,
      sig(signal),
    ),
  create: (body: OfferingInput) => apiRequest<{ offering: Offering }>("/v1/offerings", { body }),
  update: (id: string, body: Partial<OfferingInput>) =>
    apiRequest<{ offering: Offering }>(`/v1/offerings/${enc(id)}`, { method: "PATCH", body }),
  setFundingInstructions: (id: string, body: FundingInstructions) =>
    apiRequest<{ adminsNotified: number }>(`/v1/offerings/${enc(id)}/funding-instructions`, {
      method: "PUT",
      body,
    }),
};

export const lpApi = {
  dashboard: (signal?: AbortSignal) => apiRequest<LpDashboard>("/v1/lp/dashboard", sig(signal)),
  capitalCalls: (signal?: AbortSignal) =>
    apiRequest<{ items: LpCapitalCall[] }>("/v1/lp/capital-calls", sig(signal)),
  transactions: (signal?: AbortSignal) =>
    apiRequest<{ items: LpTransaction[] }>("/v1/lp/transactions", sig(signal)),
  transactionsCsv: () => apiFile("/v1/lp/transactions", { query: { format: "csv" } }, "transactions.csv"),
  documents: (q: { category?: DocumentCategory | ""; taxYear?: number | "" } = {}, signal?: AbortSignal) =>
    apiRequest<LpDocumentsResponse>("/v1/lp/documents", { query: q, ...sig(signal) }),
  downloadDocument: (id: string) =>
    apiRequest<SignedUrl>(`/v1/lp/documents/${enc(id)}/download`, { method: "POST" }),
  updates: (signal?: AbortSignal) => apiRequest<{ items: LpUpdateSummary[] }>("/v1/lp/updates", sig(signal)),
  update: (id: string, signal?: AbortSignal) =>
    apiRequest<LpUpdate>(`/v1/lp/updates/${enc(id)}`, sig(signal)),
  bankDetails: (signal?: AbortSignal) =>
    apiRequest<{ items: LpBankDetailsItem[] }>("/v1/lp/bank-details", sig(signal)),
  confirmBankDetails: (distributionId: string, entityId: string, body: BankDetailsInput) =>
    apiRequest<{ usableAfter: IsoDateTime }>(`/v1/lp/bank-details/${enc(distributionId)}/${enc(entityId)}`, {
      method: "PUT",
      body,
    }),
};

// Reports
export type ReportKind =
  "cap_table" | "commitments" | "contributions" | "distributions" | "investor_list" | "tax_package";
export interface ReportRequest {
  kind: ReportKind;
  format: "csv" | "xlsx";
  fundId?: string;
  from?: IsoDate;
  to?: IsoDate;
  taxYear?: number;
  includeTaxIds?: boolean;
}
export interface ReportJob {
  id: string;
  kind: ReportKind;
  format: "csv" | "xlsx";
  status: "queued" | "running" | "done" | "failed" | "expired" | string;
  rowCount: number | null;
  error: string | null;
  createdAt: IsoDateTime;
  finishedAt: IsoDateTime | null;
  expiresAt: IsoDateTime | null;
}
export type ReportResult =
  | { kind: "file"; file: DownloadedFile; rows: number | null }
  | { kind: "job"; job: { id: string; status: string; rows: number } };

export const reportsApi = {
  /** Small exports come back as a file (200); large ones become a background job (202). */
  run: async (body: ReportRequest): Promise<ReportResult> => {
    const res = await send("/v1/reports", { body }, "*/*");
    if (res.status === 202)
      return {
        kind: "job",
        job: ((await res.json()) as { job: { id: string; status: string; rows: number } }).job,
      };
    const disposition = res.headers.get("content-disposition") ?? "";
    const match = /filename="?([^";]+)"?/i.exec(disposition);
    const rows = res.headers.get("x-row-count");
    return {
      kind: "file",
      file: { blob: await res.blob(), filename: match?.[1] ?? `${body.kind}.${body.format}` },
      rows: rows && /^\d+$/.test(rows) ? Number(rows) : null,
    };
  },
  jobs: (signal?: AbortSignal) => apiRequest<{ items: ReportJob[] }>("/v1/reports/jobs", sig(signal)),
  downloadJob: (id: string) =>
    apiRequest<SignedUrl>(`/v1/reports/jobs/${enc(id)}/download`, { method: "POST" }),
};

/** PUT a file straight to a presigned storage URL (no cookies, no API proxy). */
export async function putToSignedUrl(url: string, file: Blob, contentType: string): Promise<void> {
  const res = await fetch(url, { method: "PUT", body: file, headers: { "Content-Type": contentType } });
  if (!res.ok) throw new ApiError(res.status, "upload_failed", "The file upload failed. Please try again.");
}

/** Lowercase hex SHA-256 of a file, computed in the browser. */
export async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Only allow same-site relative return paths (prevents open redirects via ?next=). */
export function safeNextPath(next: string | null | undefined, fallback: string): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  return next;
}

// ---------------------------------------------------------------------------
// GP dashboard (GET /v1/dashboard). Sections the user can't read come back null.
// ---------------------------------------------------------------------------
export interface DashboardTotals {
  funds: number;
  investors: number;
  commitmentCents: Cents;
  contributedCents: Cents;
  unfundedCents: Cents;
  /** LP distributions to date; null without distribution access. */
  distributedCents: Cents | null;
}
export interface DashboardFund {
  id: string;
  name: string;
  investors: number;
  commitmentCents: Cents;
  contributedCents: Cents;
  unfundedCents: Cents;
  distributedCents: Cents | null;
}
export type DashboardAttentionKind =
  | "capital_call_overdue"
  | "capital_call_open"
  | "capital_call_draft"
  | "distribution_payments_failed"
  | "distribution_to_authorize"
  | "distribution_to_confirm"
  | "distribution_to_pay"
  | "subscriptions_to_countersign"
  | "k1_failed"
  | "k1_review"
  | "documents_scan_failed"
  | "documents_to_review";
export type DashboardAttentionArea = "capital_calls" | "distributions" | "subscriptions" | "k1" | "documents";
export interface DashboardAttentionItem {
  kind: DashboardAttentionKind;
  key: string;
  tone: "danger" | "warning" | "info";
  /** App path that resolves the item. */
  href: string;
  objectId: string | null;
  fundId: string | null;
  fundName: string | null;
  /** Offering name, for subscriptions. */
  label: string | null;
  date: IsoDate | null;
  amountCents: Cents | null;
  count: number | null;
  taxYear: number | null;
  canAct: boolean;
  /** "dual_control": this user created or confirmed the distribution, so someone else authorizes it. */
  blockedReason: "permission" | "dual_control" | null;
}
export interface DashboardActivity {
  seq: string;
  at: IsoDateTime;
  actorName: string | null;
  action: string;
  objectType: string;
  objectId: string | null;
  /** Plain-language sentence, e.g. "Activated a capital call". */
  summary: string;
  fundId: string | null;
  fundName: string | null;
  href: string | null;
}
export interface Dashboard {
  totals: DashboardTotals | null;
  funds: DashboardFund[] | null;
  attention: { checked: DashboardAttentionArea[]; items: DashboardAttentionItem[] };
  activity: DashboardActivity[] | null;
}

export const dashboardApi = {
  get: (signal?: AbortSignal) => apiRequest<Dashboard>("/v1/dashboard", sig(signal)),
};

// ---------------------------------------------------------------------------
// Subscriptions and subscription agreement PDFs (SUB-01)
// ---------------------------------------------------------------------------

export type SubscriptionStatus =
  | "invited"
  | "started"
  | "submitted"
  | "signed"
  | "countersigned"
  | "funding_pending"
  | "funded"
  | "accepted"
  | "declined"
  | "withdrawn"
  | "expired";

export interface Subscription {
  id: string;
  status: SubscriptionStatus;
  offeringId: string;
  offeringName: string;
  exemption: "506b" | "506c";
  contactId: string;
  entityId: string | null;
  entityLegalName: string | null;
  classId: string | null;
  amountCents: Cents;
  accreditationMethod: string | null;
  /** SHA-256 of the canonical content the investor signs (set on submit). */
  documentSha256: string | null;
  positionId: string | null;
  signedAt: IsoDateTime | null;
  countersignedAt: IsoDateTime | null;
  fundedAt: IsoDateTime | null;
  acceptedAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  /** GP list only. */
  countersignBlockers?: string[];
}

export type SubscriptionPdfUrl = SignedUrl & { documentId: string };

/** A signed PDF exists (or is rendered on first download) once the investor has signed. */
export function hasSubscriptionPdf(s: Subscription): boolean {
  return s.signedAt !== null;
}

/** Before signing, the investor can download an unsigned preview. */
export function canPreviewSubscription(s: Subscription): boolean {
  return s.status === "invited" || s.status === "started" || s.status === "submitted";
}

export const subscriptionsApi = {
  list: (q: { offeringId?: string; status?: SubscriptionStatus } = {}, signal?: AbortSignal) =>
    apiRequest<{ items: Subscription[] }>("/v1/subscriptions", { query: q, ...sig(signal) }),
  downloadPdf: (id: string) =>
    apiRequest<SubscriptionPdfUrl>(`/v1/subscriptions/${enc(id)}/pdf/download`, { method: "POST" }),
};

export const lpSubscriptionsApi = {
  list: (signal?: AbortSignal) => apiRequest<{ items: Subscription[] }>("/v1/lp/subscriptions", sig(signal)),
  downloadPdf: (id: string) =>
    apiRequest<SubscriptionPdfUrl>(`/v1/lp/subscriptions/${enc(id)}/pdf/download`, { method: "POST" }),
  previewPdf: (id: string) =>
    apiFile(`/v1/lp/subscriptions/${enc(id)}/preview.pdf`, {}, "subscription-preview.pdf"),
};
