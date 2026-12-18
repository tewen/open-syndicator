-- SUB-01: subscription agreement PDFs generated in-house (QUESTIONS.md #26).
-- One row per signing stage. Signing queues a row; the worker renders it, or the first download
-- does if the worker hasn't yet. The rendered file is a `documents` row (category sub_doc,
-- scoped to the subscriber's entity), so it shows in the LP vault and the GP document list.
CREATE TABLE subscription_pdfs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  subscription_id uuid NOT NULL REFERENCES subscriptions(id),
  stage text NOT NULL CHECK (stage IN ('signed', 'countersigned')),
  -- The canonical JSON the signature binds to, captured at signing. NULL for subscriptions signed
  -- before this table existed; those render from the current content and say if it no longer matches.
  content text,
  content_sha256 bytea NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'done', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  error text,
  document_id uuid REFERENCES documents(id),
  -- Set when the GP reopens the subscription (its signatures are voided).
  voided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  rendered_at timestamptz
);
CREATE UNIQUE INDEX subscription_pdfs_live_idx ON subscription_pdfs (subscription_id, stage) WHERE voided_at IS NULL;
CREATE INDEX subscription_pdfs_queue_idx ON subscription_pdfs (created_at) WHERE status = 'queued';
SELECT os_enable_tenant_rls('subscription_pdfs');

CREATE FUNCTION os_queued_subscription_pdfs(p_limit integer)
RETURNS TABLE (organization_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.organization_id, s.id FROM subscription_pdfs s
  WHERE s.status = 'queued' AND s.voided_at IS NULL ORDER BY s.created_at LIMIT least(p_limit, 50)
$$;
REVOKE ALL ON FUNCTION os_queued_subscription_pdfs(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_queued_subscription_pdfs(integer) TO os_app;
ALTER FUNCTION os_queued_subscription_pdfs(integer) OWNER TO os_definer;
GRANT SELECT (organization_id, id, status, voided_at, created_at) ON subscription_pdfs TO os_definer;

-- Backfill: queue the latest stage for subscriptions already signed. Migrations run as the database
-- owner; where that role is subject to row-level security this inserts nothing, and each PDF is
-- rendered on its first download instead.
INSERT INTO subscription_pdfs (organization_id, subscription_id, stage, content_sha256)
SELECT s.organization_id, s.id, CASE WHEN s.countersigned_at IS NOT NULL THEN 'countersigned' ELSE 'signed' END, s.document_sha256
FROM subscriptions s
WHERE s.signed_at IS NOT NULL AND s.document_sha256 IS NOT NULL
  AND s.status IN ('signed', 'countersigned', 'funding_pending', 'funded', 'accepted');
