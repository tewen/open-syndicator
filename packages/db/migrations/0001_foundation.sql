-- open-syndicator foundation schema (spec §3, PLT-01, PLT-04).
-- Conventions: UUIDv7 primary keys, money as BIGINT cents, rates as NUMERIC(12,8),
-- every tenant table has organization_id with a FORCED row-level security policy.

-- ---------------------------------------------------------------------------
-- Session context helpers. The app sets these with SET LOCAL inside each transaction.
-- ---------------------------------------------------------------------------
CREATE FUNCTION app_org_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.org_id', true), '')::uuid $$;

CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

-- Apply the standard tenant policy: rows are visible and writable only inside their organization.
CREATE FUNCTION os_enable_tenant_rls(tbl regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id())',
    tbl);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO os_app', tbl);
END $$;

CREATE FUNCTION os_touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ---------------------------------------------------------------------------
-- Identity and access
-- ---------------------------------------------------------------------------
CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  custom_domain text UNIQUE,
  custom_domain_verified_at timestamptz,
  branding_json jsonb NOT NULL DEFAULT '{}',
  plan text NOT NULL DEFAULT 'self_hosted',
  mfa_required boolean NOT NULL DEFAULT true,
  dual_control_distributions boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Organizations are visible to members only; creation goes through a SECURITY DEFINER function.
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY org_self ON organizations USING (id = app_org_id()) WITH CHECK (id = app_org_id());
GRANT SELECT, UPDATE ON organizations TO os_app;

-- Global users: one login spans sponsors (PORT-02). Not tenant scoped.
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  email text NOT NULL,
  email_normalized text GENERATED ALWAYS AS (lower(btrim(email))) STORED UNIQUE,
  display_name text,
  password_hash text,
  totp_secret_enc bytea,
  totp_enabled_at timestamptz,
  failed_login_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  email_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON users TO os_app;

CREATE TABLE webauthn_credentials (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id text NOT NULL UNIQUE,
  public_key bytea NOT NULL,
  counter bigint NOT NULL DEFAULT 0,
  transports text[] NOT NULL DEFAULT '{}',
  name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
GRANT SELECT, INSERT, UPDATE, DELETE ON webauthn_credentials TO os_app;

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  -- SHA-256 of the opaque session token; the token itself is never stored.
  token_hash bytea NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_org_id uuid REFERENCES organizations(id),
  mfa_verified_at timestamptz,
  step_up_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  ip inet,
  user_agent text
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON sessions TO os_app;

CREATE TYPE membership_role AS ENUM ('gp_admin', 'gp_staff', 'gp_readonly', 'lp_investor', 'lp_delegate');

CREATE TABLE memberships (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid NOT NULL REFERENCES users(id),
  role membership_role NOT NULL,
  -- Restricts what the role can see: { "funds": [...], "offerings": [...], "docCategories": [...], "maskedFields": [...] }
  scopes_json jsonb NOT NULL DEFAULT '{}',
  contact_id uuid, -- for LP roles: the Contact record this login represents
  created_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz,
  UNIQUE (organization_id, user_id)
);
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
-- Members of the org see its memberships; a user can always see their own memberships across orgs
-- (needed to list the sponsors they belong to at login, PORT-02).
CREATE POLICY membership_read ON memberships FOR SELECT
  USING (organization_id = app_org_id() OR user_id = app_user_id());
CREATE POLICY membership_write ON memberships FOR INSERT WITH CHECK (organization_id = app_org_id());
CREATE POLICY membership_update ON memberships FOR UPDATE
  USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
CREATE POLICY membership_delete ON memberships FOR DELETE USING (organization_id = app_org_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON memberships TO os_app;

-- Bootstrapping: create an org and its first admin atomically (bypasses RLS by design, narrowly).
CREATE FUNCTION os_create_organization(p_name text, p_slug text, p_admin_user uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org uuid;
BEGIN
  INSERT INTO organizations (name, slug) VALUES (p_name, p_slug) RETURNING id INTO v_org;
  INSERT INTO memberships (organization_id, user_id, role) VALUES (v_org, p_admin_user, 'gp_admin');
  RETURN v_org;
END $$;
REVOKE ALL ON FUNCTION os_create_organization(text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_create_organization(text, text, uuid) TO os_app;

-- Resolve an organization by slug or verified custom domain before a tenant context exists.
CREATE FUNCTION os_resolve_org(p_host_or_slug text)
RETURNS TABLE (id uuid, slug text, name text, branding_json jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.slug, o.name, o.branding_json FROM organizations o
  WHERE o.slug = p_host_or_slug
     OR (o.custom_domain = p_host_or_slug AND o.custom_domain_verified_at IS NOT NULL)
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION os_resolve_org(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_resolve_org(text) TO os_app;

-- Both bootstrap functions run as os_definer (BYPASSRLS, NOLOGIN), never as the app role.
GRANT SELECT, INSERT ON organizations, memberships TO os_definer;
ALTER FUNCTION os_create_organization(text, text, uuid) OWNER TO os_definer;
ALTER FUNCTION os_resolve_org(text) OWNER TO os_definer;

-- ---------------------------------------------------------------------------
-- Investors (CRM-01)
-- ---------------------------------------------------------------------------
CREATE TYPE contact_status AS ENUM ('lead', 'prospect', 'investor', 'inactive');

CREATE TABLE contacts (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  first_name text NOT NULL,
  last_name text NOT NULL,
  email text,
  email_normalized text GENERATED ALWAYS AS (lower(btrim(email))) STORED,
  phone text,
  address_json jsonb NOT NULL DEFAULT '{}',
  tags text[] NOT NULL DEFAULT '{}',
  source text,
  -- 506(b): when and how the relationship began (spec §8).
  relationship_started_at date,
  relationship_notes text,
  is_accredited_self_cert boolean,
  is_sophisticated boolean NOT NULL DEFAULT false,
  owner_user_id uuid REFERENCES users(id),
  status contact_status NOT NULL DEFAULT 'lead',
  marketing_opt_out boolean NOT NULL DEFAULT false,
  k1_e_delivery_consent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX contacts_keyset_idx ON contacts (organization_id, created_at, id);
CREATE INDEX contacts_email_idx ON contacts (organization_id, email_normalized);
CREATE INDEX contacts_tags_idx ON contacts USING gin (tags);
SELECT os_enable_tenant_rls('contacts');

CREATE TYPE entity_type AS ENUM ('individual', 'joint', 'llc', 'lp', 'corporation', 'trust', 'ira', 'sdira', 'other');
CREATE TYPE verification_status AS ENUM ('none', 'pending', 'self_certified', 'verified', 'rejected', 'expired');

CREATE TABLE investing_entities (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  type entity_type NOT NULL,
  legal_name text NOT NULL,
  tax_id_enc bytea,
  tax_id_last4 text CHECK (tax_id_last4 ~ '^[0-9]{4}$'),
  tax_id_hmac bytea,
  custodian_name text,
  custodian_tax_id_enc bytea,
  custodian_tax_id_last4 text,
  custodian_account_last4 text,
  fbo_titling text,
  accreditation_status verification_status NOT NULL DEFAULT 'none',
  kyc_status verification_status NOT NULL DEFAULT 'none',
  address_json jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- CRM-01 AC: an SDIRA entity requires the custodian name and custodian tax ID.
  CONSTRAINT sdira_requires_custodian CHECK (
    type NOT IN ('ira', 'sdira') OR (custodian_name IS NOT NULL AND custodian_tax_id_enc IS NOT NULL)
  )
);
CREATE INDEX entities_keyset_idx ON investing_entities (organization_id, created_at, id);
CREATE INDEX entities_last4_idx ON investing_entities (organization_id, tax_id_last4);
CREATE INDEX entities_hmac_idx ON investing_entities (organization_id, tax_id_hmac);
SELECT os_enable_tenant_rls('investing_entities');

CREATE TYPE contact_entity_role_type AS ENUM ('owner', 'signer', 'delegate');

CREATE TABLE contact_entity_roles (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  entity_id uuid NOT NULL REFERENCES investing_entities(id) ON DELETE CASCADE,
  role contact_entity_role_type NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contact_id, entity_id, role)
);
CREATE INDEX cer_entity_idx ON contact_entity_roles (organization_id, entity_id);
SELECT os_enable_tenant_rls('contact_entity_roles');

-- ---------------------------------------------------------------------------
-- Funds and ownership (CAP-01)
-- ---------------------------------------------------------------------------
CREATE TYPE fund_structure AS ENUM ('syndication', 'fund', 'spv', 'fund_of_funds');

CREATE TABLE funds (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL,
  structure fund_structure NOT NULL DEFAULT 'syndication',
  currency char(3) NOT NULL DEFAULT 'USD',
  close_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
SELECT os_enable_tenant_rls('funds');

CREATE TABLE assets (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fund_id uuid NOT NULL REFERENCES funds(id),
  name text NOT NULL,
  address_json jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT os_enable_tenant_rls('assets');

CREATE TABLE asset_valuations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  asset_id uuid NOT NULL REFERENCES assets(id),
  as_of date NOT NULL,
  value_cents bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT os_enable_tenant_rls('asset_valuations');

CREATE TABLE fund_navs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fund_id uuid NOT NULL REFERENCES funds(id),
  as_of date NOT NULL,
  nav_cents bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fund_id, as_of)
);
SELECT os_enable_tenant_rls('fund_navs');

CREATE TABLE equity_classes (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fund_id uuid NOT NULL REFERENCES funds(id),
  name text NOT NULL,
  unit_price_cents bigint NOT NULL CHECK (unit_price_cents > 0),
  class_ownership_pct numeric(12, 8) NOT NULL CHECK (class_ownership_pct BETWEEN 0 AND 1),
  pref_rate numeric(12, 8),
  priority integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fund_id, name)
);
SELECT os_enable_tenant_rls('equity_classes');

CREATE TABLE positions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fund_id uuid NOT NULL REFERENCES funds(id),
  class_id uuid NOT NULL REFERENCES equity_classes(id),
  entity_id uuid NOT NULL REFERENCES investing_entities(id),
  -- Cached from the ledger in the same transaction as each ledger write (CAP-01: no direct edits).
  units numeric(24, 8) NOT NULL DEFAULT 0,
  commitment_cents bigint NOT NULL DEFAULT 0 CHECK (commitment_cents >= 0),
  contributed_cents bigint NOT NULL DEFAULT 0 CHECK (contributed_cents >= 0),
  unfunded_cents bigint NOT NULL DEFAULT 0 CHECK (unfunded_cents >= 0),
  effective_date date NOT NULL,
  subscription_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX positions_fund_idx ON positions (organization_id, fund_id, class_id);
CREATE INDEX positions_entity_idx ON positions (organization_id, entity_id);
SELECT os_enable_tenant_rls('positions');

CREATE TYPE ledger_kind AS ENUM (
  'commitment', 'contribution', 'return_of_capital', 'pref_paid', 'profit', 'transfer_in', 'transfer_out', 'redemption'
);

-- The position ledger is the source of truth for ownership and capital. Append-only.
CREATE TABLE position_ledger_entries (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  position_id uuid NOT NULL REFERENCES positions(id),
  kind ledger_kind NOT NULL,
  effective_date date NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  units_delta numeric(24, 8) NOT NULL DEFAULT 0,
  method text, -- ach, wire, check, manual
  source_type text, -- capital_call_line, distribution_line_item, import, subscription
  source_id uuid,
  import_batch_id uuid,
  memo text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_position_idx ON position_ledger_entries (organization_id, position_id, effective_date);
CREATE INDEX ledger_keyset_idx ON position_ledger_entries (organization_id, created_at, id);
SELECT os_enable_tenant_rls('position_ledger_entries');
REVOKE UPDATE, DELETE ON position_ledger_entries FROM os_app;

-- ---------------------------------------------------------------------------
-- Offerings, commitments, subscriptions (RAISE-01/02, SUB-01/02)
-- ---------------------------------------------------------------------------
CREATE TYPE offering_exemption AS ENUM ('506b', '506c');
CREATE TYPE offering_status AS ENUM ('draft', 'private', 'published', 'closed');

CREATE TABLE offerings (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fund_id uuid NOT NULL REFERENCES funds(id),
  slug text NOT NULL,
  name text NOT NULL,
  summary text,
  body_markdown text,
  key_terms_json jsonb NOT NULL DEFAULT '{}',
  exemption offering_exemption NOT NULL DEFAULT '506b',
  status offering_status NOT NULL DEFAULT 'draft',
  min_investment_cents bigint CHECK (min_investment_cents >= 0),
  target_raise_cents bigint CHECK (target_raise_cents >= 0),
  soft_commit_limit_cents bigint,
  -- { "tags": [...], "contactIds": [...] }: who may view (in addition to GP approval for 506(b)).
  visibility_rules_json jsonb NOT NULL DEFAULT '{}',
  funding_instructions_json jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, slug),
  -- A 506(b) offering is never public: 'published' (public) is only valid for 506(c).
  CONSTRAINT b_never_public CHECK (NOT (exemption = '506b' AND status = 'published'))
);
SELECT os_enable_tenant_rls('offerings');

-- GP approval for a contact to view a private offering (506(b) relationship gating).
CREATE TABLE offering_access (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  offering_id uuid NOT NULL REFERENCES offerings(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (offering_id, contact_id)
);
SELECT os_enable_tenant_rls('offering_access');

CREATE TYPE commitment_type AS ENUM ('soft', 'hard');
CREATE TYPE commitment_status AS ENUM ('active', 'converted', 'withdrawn', 'declined');

CREATE TABLE commitments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  offering_id uuid NOT NULL REFERENCES offerings(id),
  contact_id uuid NOT NULL REFERENCES contacts(id),
  entity_id uuid REFERENCES investing_entities(id),
  class_id uuid REFERENCES equity_classes(id),
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  type commitment_type NOT NULL,
  status commitment_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX commitments_offering_idx ON commitments (organization_id, offering_id, type, status);
SELECT os_enable_tenant_rls('commitments');

CREATE TYPE subscription_status AS ENUM (
  'invited', 'started', 'submitted', 'signed', 'countersigned', 'funding_pending', 'funded', 'accepted',
  'declined', 'withdrawn', 'expired'
);

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  commitment_id uuid NOT NULL UNIQUE REFERENCES commitments(id),
  status subscription_status NOT NULL DEFAULT 'invited',
  answers_json jsonb NOT NULL DEFAULT '{}',
  -- SUB-02: accreditation method and evidence for this subscription.
  accreditation_method text, -- self_cert | third_party | min_investment
  accreditation_evidence_json jsonb NOT NULL DEFAULT '{}',
  accreditation_expires_at date,
  signed_at timestamptz,
  countersigned_at timestamptz,
  funded_at timestamptz,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
SELECT os_enable_tenant_rls('subscriptions');

-- ESIGN/UETA: consent, intent, attribution, integrity (spec §8).
CREATE TABLE signatures (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  subscription_id uuid NOT NULL REFERENCES subscriptions(id),
  document_id uuid,
  signer_user_id uuid NOT NULL REFERENCES users(id),
  signer_role text NOT NULL, -- lp, co_signer, custodian, gp
  signer_name text NOT NULL,
  consent_text text NOT NULL,
  consented_at timestamptz NOT NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  document_sha256 bytea NOT NULL,
  ip inet,
  user_agent text,
  voided_at timestamptz,
  void_reason text
);
SELECT os_enable_tenant_rls('signatures');
REVOKE DELETE ON signatures FROM os_app;

-- ---------------------------------------------------------------------------
-- Capital activity (CAP-02/03, DIST-01..03)
-- ---------------------------------------------------------------------------
CREATE TYPE capital_call_mode AS ENUM ('pct_of_unfunded', 'fixed_amount');
CREATE TYPE capital_call_status AS ENUM ('draft', 'active', 'closed');

CREATE TABLE capital_calls (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fund_id uuid NOT NULL REFERENCES funds(id),
  mode capital_call_mode NOT NULL,
  pct numeric(12, 8),
  total_cents bigint,
  due_date date NOT NULL,
  status capital_call_status NOT NULL DEFAULT 'draft',
  activated_quietly boolean NOT NULL DEFAULT false,
  activated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mode_fields CHECK (
    (mode = 'pct_of_unfunded' AND pct IS NOT NULL) OR (mode = 'fixed_amount' AND total_cents IS NOT NULL)
  )
);
SELECT os_enable_tenant_rls('capital_calls');

CREATE TABLE capital_call_lines (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  capital_call_id uuid NOT NULL REFERENCES capital_calls(id) ON DELETE CASCADE,
  position_id uuid NOT NULL REFERENCES positions(id),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  paid_cents bigint NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
  status text NOT NULL DEFAULT 'unpaid', -- unpaid | partial | paid
  UNIQUE (capital_call_id, position_id)
);
SELECT os_enable_tenant_rls('capital_call_lines');

CREATE TABLE waterfall_plans (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fund_id uuid NOT NULL REFERENCES funds(id),
  version integer NOT NULL,
  name text NOT NULL,
  -- Ordered tiers, validated by @os/finance WaterfallTier. Immutable once used_at is set.
  tiers_json jsonb NOT NULL,
  used_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fund_id, version)
);
SELECT os_enable_tenant_rls('waterfall_plans');

CREATE FUNCTION os_waterfall_plan_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.used_at IS NOT NULL THEN
    RAISE EXCEPTION 'waterfall plan % v% has been used and is immutable; create a new version', OLD.id, OLD.version;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER waterfall_plan_immutable BEFORE UPDATE ON waterfall_plans
  FOR EACH ROW WHEN (OLD.used_at IS NOT NULL) EXECUTE FUNCTION os_waterfall_plan_immutable();

CREATE TYPE distribution_status AS ENUM (
  'draft', 'confirmed', 'authorized', 'sending', 'completed', 'partially_failed', 'cancelled'
);

CREATE TABLE distributions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fund_id uuid NOT NULL REFERENCES funds(id),
  plan_id uuid NOT NULL REFERENCES waterfall_plans(id),
  distribution_date date NOT NULL,
  total_cents bigint NOT NULL CHECK (total_cents >= 0),
  status distribution_status NOT NULL DEFAULT 'draft',
  classification text NOT NULL DEFAULT 'operating', -- operating | capital_event | other
  confirmed_by uuid REFERENCES users(id),
  confirmed_at timestamptz,
  authorized_by uuid REFERENCES users(id),
  authorized_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT os_enable_tenant_rls('distributions');

CREATE TABLE distribution_line_items (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  distribution_id uuid NOT NULL REFERENCES distributions(id) ON DELETE CASCADE,
  position_id uuid REFERENCES positions(id), -- NULL for the GP promote / fee lines
  participant text NOT NULL, -- position id or 'gp'
  tier_id text NOT NULL,
  kind text NOT NULL,
  amount_cents bigint NOT NULL,
  deduction_cents bigint NOT NULL DEFAULT 0,
  deduction_label text,
  net_cents bigint GENERATED ALWAYS AS (amount_cents - deduction_cents) STORED,
  override_reason text,
  payment_id uuid
);
CREATE INDEX dli_dist_idx ON distribution_line_items (organization_id, distribution_id);
SELECT os_enable_tenant_rls('distribution_line_items');

CREATE TABLE bank_account_refs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  entity_id uuid REFERENCES investing_entities(id),
  provider text NOT NULL,
  provider_token text NOT NULL, -- never the raw account number (spec §6.1 item 5)
  last4 text NOT NULL CHECK (last4 ~ '^[0-9]{4}$'),
  routing_number text CHECK (routing_number ~ '^[0-9]{9}$'),
  account_type text NOT NULL DEFAULT 'checking',
  verified_at timestamptz,
  usable_after timestamptz NOT NULL DEFAULT now(), -- 24h cooling period after changes (PORT-03)
  created_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz
);
SELECT os_enable_tenant_rls('bank_account_refs');

CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  method text NOT NULL CHECK (method IN ('ach', 'check', 'wire', 'manual')),
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  bank_account_ref_id uuid REFERENCES bank_account_refs(id),
  check_number text,
  provider_ref text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'success', 'mailed', 'error', 'manual')),
  failure_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
SELECT os_enable_tenant_rls('payments');

-- ---------------------------------------------------------------------------
-- Documents and communications (DOC-01/02, COMM-01)
-- ---------------------------------------------------------------------------
CREATE TYPE document_scope AS ENUM ('org', 'fund', 'offering', 'entity', 'position');
CREATE TYPE document_category AS ENUM ('k1', 'sub_doc', 'report', 'notice', 'other');

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  scope document_scope NOT NULL,
  scope_id uuid,
  category document_category NOT NULL,
  title text NOT NULL,
  tax_year smallint,
  storage_key text NOT NULL,
  content_type text NOT NULL DEFAULT 'application/pdf',
  size_bytes bigint,
  sha256 bytea NOT NULL,
  scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'clean', 'infected', 'error')),
  review_status text NOT NULL DEFAULT 'none' CHECK (review_status IN ('none', 'pending', 'approved')),
  published_at timestamptz,
  superseded_by uuid REFERENCES documents(id),
  uploaded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_scope_idx ON documents (organization_id, scope, scope_id, category);
SELECT os_enable_tenant_rls('documents');

CREATE TABLE communications (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  subject text NOT NULL,
  body_markdown text NOT NULL,
  audience_query jsonb NOT NULL, -- { "funds": [...], "offerings": [...], "tags": [...] }
  is_marketing boolean NOT NULL DEFAULT false,
  cc text[] NOT NULL DEFAULT '{}',
  bcc text[] NOT NULL DEFAULT '{}',
  scheduled_for timestamptz,
  sent_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT os_enable_tenant_rls('communications');

CREATE TABLE communication_recipients (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  communication_id uuid NOT NULL REFERENCES communications(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES contacts(id),
  tracking_token uuid NOT NULL DEFAULT uuidv7() UNIQUE,
  delivered_at timestamptz,
  opened_at timestamptz,
  open_count integer NOT NULL DEFAULT 0,
  click_count integer NOT NULL DEFAULT 0,
  UNIQUE (communication_id, contact_id)
);
SELECT os_enable_tenant_rls('communication_recipients');

CREATE TABLE import_batches (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  kind text NOT NULL,
  file_sha256 bytea NOT NULL,
  dry_run boolean NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  summary_json jsonb NOT NULL DEFAULT '{}',
  rolled_back_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT os_enable_tenant_rls('import_batches');

-- ---------------------------------------------------------------------------
-- Audit log (PLT-04): append-only, hash-chained per organization, partitioned monthly.
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
  id uuid NOT NULL DEFAULT uuidv7(),
  organization_id uuid NOT NULL,
  seq bigint NOT NULL,
  actor_user_id uuid,
  action text NOT NULL, -- create | update | delete | read_sensitive | login | export | ...
  object_type text NOT NULL,
  object_id uuid,
  field_diffs_json jsonb NOT NULL DEFAULT '{}', -- sensitive values masked by the app
  ip inet,
  user_agent text,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  prev_hash bytea NOT NULL,
  hash bytea NOT NULL,
  PRIMARY KEY (id, at)
) PARTITION BY RANGE (at);
CREATE INDEX audit_org_at_idx ON audit_log (organization_id, at DESC);
CREATE INDEX audit_object_idx ON audit_log (organization_id, object_type, object_id);
CREATE TABLE audit_log_default PARTITION OF audit_log DEFAULT;

CREATE FUNCTION os_create_audit_partition(p_month date) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_start date := date_trunc('month', p_month)::date;
  v_name text := 'audit_log_' || to_char(v_start, 'YYYYMM');
BEGIN
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS %I PARTITION OF audit_log FOR VALUES FROM (%L) TO (%L)',
    v_name, v_start, (v_start + interval '1 month')::date);
END $$;
SELECT os_create_audit_partition((now() + (n || ' months')::interval)::date) FROM generate_series(0, 2) n;

-- Hash chain: hash = sha256(prev_hash || canonical entry). An advisory lock per organization
-- serializes inserts so the chain has no forks.
CREATE FUNCTION os_audit_chain() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_prev bytea; v_seq bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit:' || NEW.organization_id::text, 0));
  SELECT hash, seq INTO v_prev, v_seq FROM audit_log
    WHERE organization_id = NEW.organization_id ORDER BY seq DESC LIMIT 1;
  NEW.prev_hash := coalesce(v_prev, '\x'::bytea);
  NEW.seq := coalesce(v_seq, 0) + 1;
  NEW.at := clock_timestamp();
  NEW.hash := sha256(NEW.prev_hash || convert_to(concat_ws('|',
    NEW.seq, NEW.organization_id, NEW.actor_user_id, NEW.action, NEW.object_type, NEW.object_id,
    NEW.field_diffs_json::text, NEW.ip, NEW.user_agent, to_char(NEW.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')
  ), 'UTF8'));
  RETURN NEW;
END $$;
CREATE TRIGGER audit_chain BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION os_audit_chain();
CREATE INDEX audit_seq_idx ON audit_log (organization_id, seq DESC);

CREATE FUNCTION os_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$;
CREATE TRIGGER audit_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION os_audit_append_only();

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_read ON audit_log FOR SELECT USING (organization_id = app_org_id());
CREATE POLICY audit_insert ON audit_log FOR INSERT WITH CHECK (organization_id = app_org_id());
GRANT SELECT, INSERT ON audit_log TO os_app;
-- UPDATE and DELETE are deliberately not granted (PLT-04 AC).

-- updated_at maintenance
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT table_name FROM information_schema.columns
           WHERE table_schema = 'public' AND column_name = 'updated_at'
  LOOP
    EXECUTE format('CREATE TRIGGER touch_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION os_touch_updated_at()', t);
  END LOOP;
END $$;
