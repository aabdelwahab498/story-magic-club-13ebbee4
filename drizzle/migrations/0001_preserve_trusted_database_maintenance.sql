CREATE OR REPLACE FUNCTION public.can_inspect_security_user(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user_id IS NOT NULL AND (
    COALESCE(auth.role(), '') = 'service_role'
    OR (COALESCE(auth.role(), '') = '' AND session_user IN ('postgres','supabase_admin'))
    OR (auth.uid() IS NOT NULL AND (
      auth.uid() = _user_id OR EXISTS (
        SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid()
        AND r.role IN ('admin'::public.app_role, 'super_admin'::public.app_role)
      )
    ))
  );
$$;
REVOKE ALL ON FUNCTION public.can_inspect_security_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_inspect_security_user(uuid) TO authenticated, service_role;
DO $$
DECLARE previous_claims text := current_setting('request.jwt.claims',true);
  own_id uuid := '00000000-0000-4000-8000-000000000001';
  foreign_id uuid := '00000000-0000-4000-8000-000000000002';
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',own_id)::text,true);
  IF public.can_inspect_security_user(foreign_id) THEN RAISE EXCEPTION 'Cross-account lookup regression'; END IF;
  PERFORM set_config('request.jwt.claims','{"role":"anon"}',true);
  IF public.can_inspect_security_user(foreign_id) THEN RAISE EXCEPTION 'Anonymous lookup regression'; END IF;
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  IF NOT public.can_inspect_security_user(foreign_id) THEN RAISE EXCEPTION 'Trusted-service regression'; END IF;
  PERFORM set_config('request.jwt.claims',COALESCE(previous_claims,''),true);
END;
$$;