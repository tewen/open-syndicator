-- Fundraising and onboarding support (RAISE-01/02, SUB-01, CRM-02).

-- Invitations: GP invites a contact to the portal (LP) or a teammate (GP role).
CREATE TABLE invitations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  email text NOT NULL,
  role membership_role NOT NULL,
  contact_id uuid REFERENCES contacts(id),
  token_hash bytea NOT NULL UNIQUE,
  invited_by uuid REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT os_enable_tenant_rls('invitations');

-- Accepting an invitation happens before the user has a tenant context, so it goes through a
-- narrowly scoped SECURITY DEFINER function that checks the token hash and expiry itself.
CREATE FUNCTION os_accept_invitation(p_token_hash bytea, p_user uuid)
RETURNS TABLE (organization_id uuid, role membership_role)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v invitations%ROWTYPE;
BEGIN
  SELECT * INTO v FROM invitations WHERE token_hash = p_token_hash FOR UPDATE;
  IF NOT FOUND OR v.accepted_at IS NOT NULL OR v.expires_at < now() THEN
    RAISE EXCEPTION 'invitation_invalid' USING ERRCODE = 'P0001';
  END IF;
  UPDATE invitations SET accepted_at = now(), accepted_user_id = p_user WHERE id = v.id;
  INSERT INTO memberships (organization_id, user_id, role, contact_id)
  VALUES (v.organization_id, p_user, v.role, v.contact_id)
  ON CONFLICT ON CONSTRAINT memberships_organization_id_user_id_key
  DO UPDATE SET disabled_at = NULL, contact_id = coalesce(memberships.contact_id, EXCLUDED.contact_id);
  RETURN QUERY SELECT v.organization_id, v.role;
END $$;
-- Look up the invited email for a token (to pre-fill the accept form).
CREATE FUNCTION os_peek_invitation(p_token_hash bytea)
RETURNS TABLE (email text, organization_name text, expired boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.email, o.name, (i.expires_at < now() OR i.accepted_at IS NOT NULL)
  FROM invitations i JOIN organizations o ON o.id = i.organization_id WHERE i.token_hash = p_token_hash
$$;
GRANT SELECT, UPDATE ON invitations TO os_definer;
GRANT UPDATE ON memberships TO os_definer;
GRANT SELECT ON organizations TO os_definer;
REVOKE ALL ON FUNCTION os_accept_invitation(bytea, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION os_peek_invitation(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_accept_invitation(bytea, uuid), os_peek_invitation(bytea) TO os_app;
ALTER FUNCTION os_accept_invitation(bytea, uuid) OWNER TO os_definer;
ALTER FUNCTION os_peek_invitation(bytea) OWNER TO os_definer;

-- Transactional outbox for email: rows are written in the business transaction and sent by the worker.
CREATE TABLE email_outbox (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  to_email text NOT NULL,
  cc text[] NOT NULL DEFAULT '{}',
  bcc text[] NOT NULL DEFAULT '{}',
  template text NOT NULL,
  -- Links and non-sensitive merge fields only; never tax IDs or bank data (COMM-01 Sec).
  data_json jsonb NOT NULL DEFAULT '{}',
  is_marketing boolean NOT NULL DEFAULT false,
  dedupe_key text,
  send_after timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, dedupe_key)
);
CREATE INDEX email_outbox_pending_idx ON email_outbox (send_after) WHERE sent_at IS NULL;
SELECT os_enable_tenant_rls('email_outbox');

-- Lead pipeline stage per offering (CRM-02).
ALTER TABLE offering_access ADD COLUMN stage text NOT NULL DEFAULT 'approved'
  CHECK (stage IN ('lead', 'approved', 'invited', 'soft_committed', 'subscribed', 'funded', 'declined'));

-- Subscriptions: funding received at closing, and representations captured for SUB-02.
ALTER TABLE subscriptions ADD COLUMN funded_cents bigint CHECK (funded_cents >= 0);
ALTER TABLE subscriptions ADD COLUMN reps_json jsonb NOT NULL DEFAULT '{}';
ALTER TABLE subscriptions ADD COLUMN document_sha256 bytea;
ALTER TABLE subscriptions ADD COLUMN position_id uuid REFERENCES positions(id);
-- One active soft commitment per contact and offering.
CREATE UNIQUE INDEX commitments_one_soft_idx ON commitments (offering_id, contact_id)
  WHERE type = 'soft' AND status = 'active';
