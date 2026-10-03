CREATE OR REPLACE FUNCTION public.can_read_story_image(_user_id uuid, _object_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seg text;
  v_story uuid;
BEGIN
  IF _user_id IS NULL OR _object_name IS NULL THEN RETURN false; END IF;
  IF public.has_role(_user_id, 'admin') OR public.has_role(_user_id, 'super_admin') THEN RETURN true; END IF;
  IF _object_name !~ '^stories/[0-9A-Fa-f-]{36}/' THEN RETURN false; END IF;
  v_seg := split_part(_object_name, '/', 2);
  IF v_seg !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN false; END IF;
  v_story := v_seg::uuid;
  RETURN EXISTS (SELECT 1 FROM public.story_requests sr WHERE sr.id = v_story AND sr.user_id = _user_id)
      OR EXISTS (SELECT 1 FROM public.ai_story_history h WHERE h.id = v_story AND h.user_id = _user_id);
END;
$$;

REVOKE ALL ON FUNCTION public.can_read_story_image(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_story_image(uuid, text) TO authenticated, service_role;

CREATE POLICY "Owners read own story images"
ON storage.objects
FOR SELECT
TO authenticated
USING (bucket_id = 'story-images' AND public.can_read_story_image(auth.uid(), name));