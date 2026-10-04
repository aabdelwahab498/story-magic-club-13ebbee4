CREATE OR REPLACE FUNCTION public.can_read_story_audio(_user_id uuid, _object_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF _user_id IS NULL OR _object_name IS NULL THEN RETURN false; END IF;
  IF _object_name LIKE '%..%' OR _object_name LIKE '%//%' THEN RETURN false; END IF;
  IF public.has_role(_user_id, 'admin') OR public.has_role(_user_id, 'super_admin') THEN RETURN true; END IF;
  IF _object_name !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9._-]{1,200}\.mp3$' THEN
    RETURN false;
  END IF;
  RETURN lower(split_part(_object_name, '/', 1)) = _user_id::text;
END;
$$;

REVOKE ALL ON FUNCTION public.can_read_story_audio(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_read_story_audio(uuid, text) TO authenticated, service_role;

DROP POLICY IF EXISTS "Owners read own story audio" ON storage.objects;
CREATE POLICY "Owners read own story audio"
ON storage.objects
FOR SELECT
TO authenticated
USING (bucket_id = 'story-audio' AND public.can_read_story_audio(auth.uid(), name));