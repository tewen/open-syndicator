-- Password resets, operator-provisioned organizations, and returned ACH payments.

-- ---------------------------------------------------------------------------
-- Password resets (PLT-02). Belongs to a global user, so not tenant scoped. No token is stored: the
-- emailed token is this id signed with SESSION_SECRET, so reading the table (or the email outbox)
-- doesn't let anyone reset a password.
-- ---------------------------------------------------------------------------
CREATE TABLE password_resets (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  ip inet,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_resets_user_idx ON password_resets (user_id, created_at) WHERE used_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON password_resets TO os_app;

-- ---------------------------------------------------------------------------
-- The super admin's list of organizations: names and admin emails only, no tenant data.
-- ---------------------------------------------------------------------------
CREATE FUNCTION os_list_organizations()
RETURNS TABLE (id uuid, name text, slug text, created_at timestamptz, admin_emails text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.name, o.slug, o.created_at,
         coalesce((SELECT array_agg(u.email ORDER BY m.created_at, u.email)
                   FROM memberships m JOIN users u ON u.id = m.user_id
                   WHERE m.organization_id = o.id AND m.role = 'gp_admin' AND m.disabled_at IS NULL), '{}')
  FROM organizations o ORDER BY o.created_at DESC, o.id DESC
$$;
REVOKE ALL ON FUNCTION os_list_organizations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_list_organizations() TO os_app;
ALTER FUNCTION os_list_organizations() OWNER TO os_definer;
GRANT SELECT (id, email) ON users TO os_definer;

-- ---------------------------------------------------------------------------
-- Returned ACH payments (DIST-03, CAP-03). The ledger is append-only, so a returned payment adds a
-- reversing entry: the negative of the original, on the original's date, pointing back at it. Sums
-- then come out as if the money had never moved. An entry can be reversed only once.
-- ---------------------------------------------------------------------------
ALTER TABLE position_ledger_entries ADD COLUMN reverses_entry_id uuid UNIQUE REFERENCES position_ledger_entries(id);
ALTER TABLE position_ledger_entries ADD COLUMN payment_id uuid REFERENCES payments(id);
ALTER TABLE position_ledger_entries DROP CONSTRAINT position_ledger_entries_amount_cents_check;
ALTER TABLE position_ledger_entries ADD CONSTRAINT position_ledger_entries_amount_cents_check
  CHECK (CASE WHEN reverses_entry_id IS NULL THEN amount_cents >= 0 ELSE amount_cents <= 0 END);

ALTER TABLE payments ADD COLUMN capital_call_line_id uuid REFERENCES capital_call_lines(id);
ALTER TABLE payments ADD COLUMN received_on date;
ALTER TABLE payments ADD COLUMN failed_on date;
ALTER TABLE payments ADD COLUMN failure_reason text;
CREATE INDEX payments_call_line_idx ON payments (capital_call_line_id) WHERE capital_call_line_id IS NOT NULL;
