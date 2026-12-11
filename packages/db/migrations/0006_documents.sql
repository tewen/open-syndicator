-- Documents and K-1 bulk matching (DOC-01/02).
ALTER TABLE documents ADD COLUMN fund_id uuid REFERENCES funds(id);
ALTER TABLE documents ADD COLUMN notified_at timestamptz;
CREATE INDEX documents_k1_idx ON documents (organization_id, category, tax_year, scope_id) WHERE published_at IS NOT NULL;
ALTER TABLE organizations ADD COLUMN require_document_review boolean NOT NULL DEFAULT false;

CREATE TABLE k1_batches (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  fund_id uuid NOT NULL REFERENCES funds(id),
  tax_year smallint NOT NULL,
  form_type text NOT NULL DEFAULT 'k1' CHECK (form_type IN ('k1', '1099', 't5013')),
  storage_key text NOT NULL,
  status text NOT NULL DEFAULT 'awaiting_upload'
    CHECK (status IN ('awaiting_upload', 'queued', 'processing', 'review', 'published', 'failed')),
  progress_done integer NOT NULL DEFAULT 0,
  progress_total integer NOT NULL DEFAULT 0,
  error text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT os_enable_tenant_rls('k1_batches');

CREATE TABLE k1_batch_items (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  batch_id uuid NOT NULL REFERENCES k1_batches(id) ON DELETE CASCADE,
  filename text NOT NULL,
  storage_key text NOT NULL,
  sha256 bytea NOT NULL,
  size_bytes bigint NOT NULL,
  -- Extracted text is never stored (DOC-02 Sec); only the outcome.
  match_status text NOT NULL CHECK (match_status IN ('matched', 'ambiguous', 'unmatched', 'resolved', 'skipped', 'rejected')),
  entity_id uuid REFERENCES investing_entities(id),
  candidates_json jsonb NOT NULL DEFAULT '[]',
  document_id uuid REFERENCES documents(id),
  resolved_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX k1_items_batch_idx ON k1_batch_items (organization_id, batch_id, match_status);
SELECT os_enable_tenant_rls('k1_batch_items');
