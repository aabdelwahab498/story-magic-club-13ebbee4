CREATE OR REPLACE FUNCTION public.can_read_story_image(_user_id uuid, _object_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_seg1 text;
  v_seg2 text;
  v_story uuid;
BEGIN
  IF _user_id IS NULL OR _object_name IS NULL THEN RETURN false; END IF;
  IF public.has_role(_user_id, 'admin') OR public.has_role(_user_id, 'super_admin') THEN RETURN true; END IF;
  IF _object_name LIKE '%..%' OR _object_name LIKE '%//%' THEN RETURN false; END IF;
  v_seg1 := split_part(_object_name, '/', 1);
  v_seg2 := split_part(_object_name, '/', 2);
  IF v_seg2 !~* v_uuid_re THEN RETURN false; END IF;

  IF v_seg1 = 'stories' THEN
    -- canonical: stories/<storyId>/illustrations/<file>
    IF _object_name !~* '^stories/[0-9a-f-]{36}/illustrations/[^/]+$' THEN RETURN false; END IF;
  ELSIF v_seg1 ~* v_uuid_re THEN
    -- legacy: <userId>/<storyId>/<file>; first segment must be the caller
    IF _object_name !~* '^[0-9a-f-]{36}/[0-9a-f-]{36}/[^/]+$' THEN RETURN false; END IF;
    IF v_seg1::uuid <> _user_id THEN RETURN false; END IF;
  ELSE
    RETURN false;
  END IF;

  v_story := v_seg2::uuid;
  RETURN EXISTS (SELECT 1 FROM public.story_requests sr WHERE sr.id = v_story AND sr.user_id = _user_id)
      OR EXISTS (SELECT 1 FROM public.ai_story_history h WHERE h.id = v_story AND h.user_id = _user_id);
END;
$$;

REVOKE ALL ON FUNCTION public.can_read_story_image(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_story_image(uuid, text) TO authenticated, service_role;