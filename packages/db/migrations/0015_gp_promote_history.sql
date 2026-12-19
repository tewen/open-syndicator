-- GP promote paid before the platform (imported history), per fund. A distribution's catch-up
-- counts it together with promote from earlier distributions, so the GP isn't caught up twice.
CREATE TABLE gp_promote_history (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fund_id uuid NOT NULL REFERENCES funds(id),
  effective_date date NOT NULL,
  amount_cents bigint NOT NULL CHECK (amount_cents > 0),
  memo text,
  import_batch_id uuid REFERENCES import_batches(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gp_promote_history_fund_idx ON gp_promote_history (organization_id, fund_id, effective_date);
SELECT os_enable_tenant_rls('gp_promote_history');
GRANT SELECT, DELETE ON gp_promote_history TO os_definer;

-- Rollback also removes imported GP promote history.
CREATE OR REPLACE FUNCTION os_rollback_import(p_batch uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org uuid := app_org_id();
  v_ledger int; v_promote int; v_positions int; v_roles int; v_entities int; v_contacts int;
  v_touched uuid[];
BEGIN
  IF v_org IS NULL THEN RAISE EXCEPTION 'no tenant context'; END IF;
  PERFORM 1 FROM import_batches
    WHERE id = p_batch AND organization_id = v_org AND dry_run = false AND rolled_back_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'import batch not found or already rolled back' USING ERRCODE = 'P0002'; END IF;

  SELECT coalesce(array_agg(DISTINCT position_id), '{}') INTO v_touched FROM position_ledger_entries
    WHERE organization_id = v_org AND import_batch_id = p_batch;
  DELETE FROM position_ledger_entries WHERE organization_id = v_org AND import_batch_id = p_batch;
  GET DIAGNOSTICS v_ledger = ROW_COUNT;
  DELETE FROM gp_promote_history WHERE organization_id = v_org AND import_batch_id = p_batch;
  GET DIAGNOSTICS v_promote = ROW_COUNT;
  DELETE FROM positions WHERE organization_id = v_org AND import_batch_id = p_batch;
  GET DIAGNOSTICS v_positions = ROW_COUNT;
  -- Positions that remain: recompute contributed/unfunded from their remaining ledger.
  UPDATE positions p SET
    contributed_cents = s.contributed,
    unfunded_cents = greatest(p.commitment_cents - s.contributed, 0)
  FROM (
    SELECT p2.id, coalesce(sum(l.amount_cents) FILTER (WHERE l.kind = 'contribution'), 0)::bigint AS contributed
    FROM positions p2 LEFT JOIN position_ledger_entries l ON l.position_id = p2.id
    WHERE p2.organization_id = v_org AND p2.id = ANY(v_touched) GROUP BY p2.id
  ) s
  WHERE p.id = s.id;
  DELETE FROM contact_entity_roles WHERE organization_id = v_org AND import_batch_id = p_batch;
  GET DIAGNOSTICS v_roles = ROW_COUNT;
  DELETE FROM investing_entities WHERE organization_id = v_org AND import_batch_id = p_batch;
  GET DIAGNOSTICS v_entities = ROW_COUNT;
  DELETE FROM contacts WHERE organization_id = v_org AND import_batch_id = p_batch;
  GET DIAGNOSTICS v_contacts = ROW_COUNT;

  UPDATE import_batches SET rolled_back_at = now(), status = 'rolled_back' WHERE id = p_batch;
  RETURN jsonb_build_object('ledger', v_ledger, 'gpPromote', v_promote, 'positions', v_positions,
                            'roles', v_roles, 'entities', v_entities, 'contacts', v_contacts);
END;
$$;
