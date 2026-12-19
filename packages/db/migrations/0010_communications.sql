-- Investor updates (COMM-01): tracking and unsubscribe by unguessable per-recipient token.
ALTER TABLE communications ADD COLUMN cancelled_at timestamptz;
ALTER TABLE communication_recipients ADD COLUMN clicked_at timestamptz;

-- Public endpoints have no tenant context; these functions touch exactly one recipient row by token.
CREATE FUNCTION os_track_open(p_token uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE communication_recipients SET opened_at = coalesce(opened_at, now()), open_count = open_count + 1
  WHERE tracking_token = p_token
$$;

-- Returns only the communication id, so the click can redirect into the portal.
CREATE FUNCTION os_track_click(p_token uuid) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  UPDATE communication_recipients
  SET clicked_at = coalesce(clicked_at, now()), opened_at = coalesce(opened_at, now()), click_count = click_count + 1
  WHERE tracking_token = p_token
  RETURNING communication_id
$$;

-- Marketing unsubscribe only; transactional notices are unaffected (COMM-01).
CREATE FUNCTION os_unsubscribe(p_token uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS $$
  WITH r AS (SELECT contact_id FROM communication_recipients WHERE tracking_token = p_token)
  UPDATE contacts SET marketing_opt_out = true, updated_at = now() WHERE id = (SELECT contact_id FROM r)
  RETURNING true
$$;

REVOKE ALL ON FUNCTION os_track_open(uuid), os_track_click(uuid), os_unsubscribe(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_track_open(uuid), os_track_click(uuid), os_unsubscribe(uuid) TO os_app;
ALTER FUNCTION os_track_open(uuid) OWNER TO os_definer;
ALTER FUNCTION os_track_click(uuid) OWNER TO os_definer;
ALTER FUNCTION os_unsubscribe(uuid) OWNER TO os_definer;
GRANT SELECT, UPDATE (opened_at, open_count, clicked_at, click_count) ON communication_recipients TO os_definer;
GRANT SELECT (id, communication_id, contact_id, tracking_token) ON communication_recipients TO os_definer;
GRANT SELECT (id), UPDATE (marketing_opt_out, updated_at) ON contacts TO os_definer;
