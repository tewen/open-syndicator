-- Contact imports can update contacts that already exist (matched by email). Each update records
-- the values it replaced and the values it set, so a rollback can restore them. A rollback only
-- restores a field that still holds the imported value, so later edits are never overwritten.
CREATE TABLE import_contact_updates (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  import_batch_id uuid NOT NULL REFERENCES import_batches(id),
  contact_id uuid NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  previous jsonb NOT NULL,
  applied jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX import_contact_updates_batch_idx ON import_contact_updates (organization_id, import_batch_id);
SELECT os_enable_tenant_rls('import_contact_updates');
GRANT SELECT, DELETE ON import_contact_updates TO os_definer;
GRANT UPDATE (first_name, last_name, phone, tags, status, source, relationship_started_at,
              relationship_notes, updated_at) ON contacts TO os_definer;

CREATE OR REPLACE FUNCTION os_rollback_import(p_batch uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_org uuid := app_org_id();
  v_ledger int; v_promote int; v_positions int; v_roles int; v_entities int; v_contacts int;
  v_restored int;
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

  -- Restore updated contacts, field by field, where the field still holds the imported value.
  UPDATE contacts c SET
    first_name = CASE WHEN u.applied ? 'first_name' AND to_jsonb(c.first_name) = u.applied->'first_name'
                      THEN u.previous->>'first_name' ELSE c.first_name END,
    last_name = CASE WHEN u.applied ? 'last_name' AND to_jsonb(c.last_name) = u.applied->'last_name'
                     THEN u.previous->>'last_name' ELSE c.last_name END,
    phone = CASE WHEN u.applied ? 'phone' AND to_jsonb(c.phone) = u.applied->'phone'
                 THEN u.previous->>'phone' ELSE c.phone END,
    tags = CASE WHEN u.applied ? 'tags' AND to_jsonb(c.tags) = u.applied->'tags'
                THEN ARRAY(SELECT jsonb_array_elements_text(u.previous->'tags')) ELSE c.tags END,
    status = CASE WHEN u.applied ? 'status' AND to_jsonb(c.status) = u.applied->'status'
                  THEN (u.previous->>'status')::contact_status ELSE c.status END,
    source = CASE WHEN u.applied ? 'source' AND to_jsonb(c.source) = u.applied->'source'
                  THEN u.previous->>'source' ELSE c.source END,
    relationship_started_at = CASE WHEN u.applied ? 'relationship_started_at'
                                     AND to_jsonb(c.relationship_started_at) = u.applied->'relationship_started_at'
                                   THEN (u.previous->>'relationship_started_at')::date
                                   ELSE c.relationship_started_at END,
    relationship_notes = CASE WHEN u.applied ? 'relationship_notes'
                                AND to_jsonb(c.relationship_notes) = u.applied->'relationship_notes'
                              THEN u.previous->>'relationship_notes' ELSE c.relationship_notes END,
    updated_at = now()
  FROM import_contact_updates u
  WHERE u.organization_id = v_org AND u.import_batch_id = p_batch AND c.id = u.contact_id;
  GET DIAGNOSTICS v_restored = ROW_COUNT;
  DELETE FROM import_contact_updates WHERE organization_id = v_org AND import_batch_id = p_batch;

  UPDATE import_batches SET rolled_back_at = now(), status = 'rolled_back' WHERE id = p_batch;
  RETURN jsonb_build_object('ledger', v_ledger, 'gpPromote', v_promote, 'positions', v_positions,
                            'roles', v_roles, 'entities', v_entities, 'contacts', v_contacts,
                            'contactsRestored', v_restored);
END;
$$;
