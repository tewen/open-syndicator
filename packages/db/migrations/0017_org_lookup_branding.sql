-- The org lookup used for a user's memberships also returns branding, so the web app can apply
-- each organization's colors and logo. Changing the return type needs a drop and re-create.
DROP FUNCTION os_resolve_org_by_id(uuid);
CREATE FUNCTION os_resolve_org_by_id(p_org uuid)
RETURNS TABLE (id uuid, slug text, name text, branding_json jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT o.id, o.slug, o.name, o.branding_json FROM organizations o
  WHERE o.id = p_org
    AND EXISTS (SELECT 1 FROM memberships m WHERE m.organization_id = o.id AND m.user_id = app_user_id())
$$;
REVOKE ALL ON FUNCTION os_resolve_org_by_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION os_resolve_org_by_id(uuid) TO os_app;
ALTER FUNCTION os_resolve_org_by_id(uuid) OWNER TO os_definer;
