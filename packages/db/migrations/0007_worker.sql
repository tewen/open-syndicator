-- Background worker discovery (outbox email, K-1 batches).
-- The worker connects as the RLS-bound app role, so it can't see across tenants. These definer
-- functions return only (organization_id, id) pairs of due work; the worker then reads and updates
-- each item inside that organization's tenant context, so RLS still guards all content.

CREATE FUNCTION os_due_outbox(p_limit integer)
RETURNS TABLE (organization_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT e.organization_id, e.id FROM email_outbox e
  WHERE e.sent_at IS NULL AND e.send_after <= now() AND e.attempts < 8
  ORDER BY e.send_after LIMIT least(p_limit, 500)
$$;
REVOKE ALL ON FUNCTION os_due_outbox(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_due_outbox(integer) TO os_app;
ALTER FUNCTION os_due_outbox(integer) OWNER TO os_definer;

CREATE FUNCTION os_queued_k1_batches(p_limit integer)
RETURNS TABLE (organization_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT b.organization_id, b.id FROM k1_batches b WHERE b.status = 'queued' ORDER BY b.created_at LIMIT least(p_limit, 50)
$$;
REVOKE ALL ON FUNCTION os_queued_k1_batches(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_queued_k1_batches(integer) TO os_app;
ALTER FUNCTION os_queued_k1_batches(integer) OWNER TO os_definer;
