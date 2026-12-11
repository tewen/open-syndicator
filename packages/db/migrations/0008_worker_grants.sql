-- The discovery functions in 0007 run as os_definer, which needs read access to the columns they scan.
GRANT SELECT (organization_id, id, sent_at, send_after, attempts) ON email_outbox TO os_definer;
GRANT SELECT (organization_id, id, status, created_at) ON k1_batches TO os_definer;
