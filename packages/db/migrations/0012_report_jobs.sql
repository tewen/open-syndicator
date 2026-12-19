-- RPT-01: exports over 5,000 rows run as background jobs.
CREATE TABLE report_jobs (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  kind text NOT NULL,
  format text NOT NULL CHECK (format IN ('csv', 'xlsx')),
  params_json jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  row_count integer,
  storage_key text,
  filename text,
  content_type text,
  error text,
  requested_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  -- Results are deleted from storage by retention; the download link stops working after this.
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days'
);
CREATE INDEX report_jobs_queue_idx ON report_jobs (status, created_at) WHERE status = 'queued';
SELECT os_enable_tenant_rls('report_jobs');

CREATE FUNCTION os_queued_report_jobs(p_limit integer)
RETURNS TABLE (organization_id uuid, id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT j.organization_id, j.id FROM report_jobs j WHERE j.status = 'queued' ORDER BY j.created_at LIMIT least(p_limit, 20)
$$;
REVOKE ALL ON FUNCTION os_queued_report_jobs(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_queued_report_jobs(integer) TO os_app;
ALTER FUNCTION os_queued_report_jobs(integer) OWNER TO os_definer;
GRANT SELECT (organization_id, id, status, created_at) ON report_jobs TO os_definer;
