-- Distribution payments and exports (DIST-02/03).
-- Originator settings from the GP's bank for NACHA files (no secrets: routing and company IDs only).
ALTER TABLE organizations ADD COLUMN nacha_settings_json jsonb NOT NULL DEFAULT '{}';
-- Which payment method each investor prefers for distributions.
ALTER TABLE investing_entities ADD COLUMN distribution_method text NOT NULL DEFAULT 'ach'
  CHECK (distribution_method IN ('ach', 'check', 'wire', 'manual'));
ALTER TABLE payments ADD COLUMN distribution_line_item_id uuid REFERENCES distribution_line_items(id);
ALTER TABLE payments ADD COLUMN payee_name text;
ALTER TABLE payments ADD COLUMN paid_at timestamptz;
CREATE INDEX payments_dli_idx ON payments (distribution_line_item_id);
ALTER TABLE distributions ADD COLUMN authorization_note text;
