-- DIST-03: investors confirm their bank details for each ACH distribution (QUESTIONS.md #39).
-- Nothing is kept on file between distributions. Each investing entity confirms one account per
-- distribution (it may have several lines, one per waterfall tier). The account number is encrypted
-- and erased once that entity's payment is recorded, the distribution ends, or 30 days pass. A keyed
-- fingerprint (HMAC) stays so the next confirmation can say whether the account changed, which is
-- the main signal of a hijacked investor login.
CREATE TABLE distribution_bank_confirmations (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  distribution_id uuid NOT NULL REFERENCES distributions(id) ON DELETE CASCADE,
  entity_id uuid NOT NULL REFERENCES investing_entities(id),
  routing_number text NOT NULL CHECK (routing_number ~ '^[0-9]{9}$'),
  account_type text NOT NULL CHECK (account_type IN ('checking', 'savings')),
  account_last4 text NOT NULL CHECK (account_last4 ~ '^[0-9]{4}$'),
  account_enc bytea, -- envelope-encrypted account number; NULL once erased
  account_fingerprint bytea NOT NULL,
  -- Compared with this entity's confirmation for its previous distribution: NULL when there was none.
  matches_previous boolean,
  confirmed_by uuid NOT NULL REFERENCES users(id),
  confirmed_as text NOT NULL CHECK (confirmed_as IN ('investor', 'sponsor')),
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  -- A new or changed account waits 24 hours before it can be paid, so the other owners and signers
  -- (who are emailed) have time to object (PORT-03).
  usable_after timestamptz NOT NULL,
  superseded_at timestamptz,
  erased_at timestamptz,
  CHECK ((account_enc IS NULL) = (erased_at IS NOT NULL))
);
CREATE UNIQUE INDEX dbc_live_idx ON distribution_bank_confirmations (distribution_id, entity_id) WHERE superseded_at IS NULL;
CREATE INDEX dbc_entity_idx ON distribution_bank_confirmations (organization_id, entity_id, confirmed_at);
CREATE INDEX dbc_unerased_idx ON distribution_bank_confirmations (confirmed_at) WHERE account_enc IS NOT NULL;
SELECT os_enable_tenant_rls('distribution_bank_confirmations');

-- Set when the GP asks investors for their bank details; investors see the request only after it.
ALTER TABLE distributions ADD COLUMN bank_details_requested_at timestamptz;

-- Worker sweep across tenants: erase account numbers that are no longer needed. Recording a
-- payment erases them at once; this catches distributions that ended or stalled.
CREATE FUNCTION os_erase_stale_bank_details() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer;
BEGIN
  UPDATE distribution_bank_confirmations c SET account_enc = NULL, erased_at = now()
  FROM distributions d
  WHERE d.id = c.distribution_id AND c.account_enc IS NOT NULL
    AND (c.superseded_at IS NOT NULL OR d.status IN ('completed', 'cancelled')
         OR c.confirmed_at < now() - interval '30 days');
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION os_erase_stale_bank_details() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_erase_stale_bank_details() TO os_app;
ALTER FUNCTION os_erase_stale_bank_details() OWNER TO os_definer;
GRANT SELECT (id, distribution_id, account_enc, superseded_at, confirmed_at) ON distribution_bank_confirmations TO os_definer;
GRANT UPDATE (account_enc, erased_at) ON distribution_bank_confirmations TO os_definer;
GRANT SELECT (id, status) ON distributions TO os_definer;
