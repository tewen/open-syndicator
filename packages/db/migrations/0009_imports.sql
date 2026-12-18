-- CSV import (DATA-01): provenance on imported rows, idempotency, and batch rollback.
ALTER TABLE contacts ADD COLUMN import_batch_id uuid REFERENCES import_batches(id);
ALTER TABLE investing_entities ADD COLUMN import_batch_id uuid REFERENCES import_batches(id);
ALTER TABLE positions ADD COLUMN import_batch_id uuid REFERENCES import_batches(id);
ALTER TABLE contact_entity_roles ADD COLUMN import_batch_id uuid REFERENCES import_batches(id);
ALTER TABLE position_ledger_entries
  ADD CONSTRAINT ledger_import_batch_fk FOREIGN KEY (import_batch_id) REFERENCES import_batches(id);

-- The same file can be committed once per kind (until rolled back).
CREATE UNIQUE INDEX import_batches_idempotency
  ON import_batches (organization_id, kind, file_sha256) WHERE dry_run = false AND rolled_back_at IS NULL;

-- Rollback deletes exactly the rows a batch created, in the caller's organization only. Ledger rows
-- are otherwise append-only, so this runs as os_definer. Foreign keys are the dependency check:
-- if anything created later references an imported row (a capital call line, a payment, a
-- subscription), the delete fails and the whole rollback is refused.
CREATE FUNCTION os_rollback_import(p_batch uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org uuid := app_org_id();
  v_ledger int; v_positions int; v_roles int; v_entities int; v_contacts int;
BEGIN
  IF v_org IS NULL THEN RAISE EXCEPTION 'no tenant context'; END IF;
  PERFORM 1 FROM import_batches
    WHERE id = p_batch AND organization_id = v_org AND dry_run = false AND rolled_back_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'import batch not found or already rolled back' USING ERRCODE = 'P0002'; END IF;

  DELETE FROM position_ledger_entries WHERE organization_id = v_org AND import_batch_id = p_batch;
  GET DIAGNOSTICS v_ledger = ROW_COUNT;
  DELETE FROM positions WHERE organization_id = v_org AND import_batch_id = p_batch;
  GET DIAGNOSTICS v_positions = ROW_COUNT;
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
REVOKE ALL ON FUNCTION os_rollback_import(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_rollback_import(uuid) TO os_app;
ALTER FUNCTION os_rollback_import(uuid) OWNER TO os_definer;
GRANT SELECT, UPDATE ON import_batches TO os_definer;
GRANT SELECT, DELETE ON position_ledger_entries, positions, contact_entity_roles, investing_entities, contacts TO os_definer;
