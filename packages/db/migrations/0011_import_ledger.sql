-- Historical ledger import (DATA-01): rollback must also restore cached position balances for
-- positions that existed before the import.
CREATE OR REPLACE FUNCTION os_rollback_import(p_batch uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org uuid := app_org_id();
  v_ledger int; v_positions int; v_roles int; v_entities int; v_contacts int;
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
  RETURN jsonb_build_object('ledger', v_ledger, 'positions', v_positions, 'roles', v_roles,
                            'entities', v_entities, 'contacts', v_contacts);
END;
$$;
GRANT UPDATE (contributed_cents, unfunded_cents) ON positions TO os_definer;
GRANT SELECT (id, organization_id, commitment_cents) ON positions TO os_definer;
