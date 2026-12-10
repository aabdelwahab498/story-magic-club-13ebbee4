-- Security hardening for the Lovable security scan findings.
--
--   1. contact_messages: no direct client inserts. The send-contact-email
--      Edge Function (service role) stores the message after validation,
--      rate limiting and moderation, so the table can no longer be flooded
--      through the Data API with the public anon key.
--   2. ai_story_history.audio_url: server controlled. Owners can no longer
--      point it at arbitrary URLs that export jobs would later download (SSRF).
--      Clearing it (NULL) stays allowed.
--   3. blog_posts: non-admin authors and editors cannot publish or approve.
--      Their inserts are forced to pending/unpublished, and content edits on
--      an approved post send it back to review.
--   4. user_api_keys.base_url: clients cannot set a custom provider URL
--      (BYOK requests must only reach canonical provider endpoints).
--
-- Every guard only applies to Data API callers (auth.role() anon/authenticated);
-- service-role Edge Functions and migrations are unaffected.

-- ---------------------------------------------------------------------------
-- 1. contact_messages
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Anyone submits contact message" ON public.contact_messages;
REVOKE INSERT ON public.contact_messages FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. ai_story_history.audio_url
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_story_audio_url()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(auth.role(), '') IN ('anon', 'authenticated') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.audio_url IS NOT NULL THEN
        RAISE EXCEPTION 'audio_url is server controlled' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.audio_url IS DISTINCT FROM OLD.audio_url AND NEW.audio_url IS NOT NULL THEN
      RAISE EXCEPTION 'audio_url is server controlled' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_story_audio_url() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS guard_story_audio_url ON public.ai_story_history;
CREATE TRIGGER guard_story_audio_url
BEFORE INSERT OR UPDATE ON public.ai_story_history
FOR EACH ROW EXECUTE FUNCTION public.guard_story_audio_url();

-- ---------------------------------------------------------------------------
-- 3. blog_posts review workflow
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_blog_post_review()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(auth.role(), '') NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  IF auth.uid() IS NOT NULL AND public.has_role(auth.uid(), 'admin'::public.app_role) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.published := false;
    NEW.published_at := NULL;
    NEW.submission_status := 'pending';
    NEW.reviewed_by := NULL;
    NEW.reviewed_at := NULL;
    RETURN NEW;
  END IF;

  -- UPDATE by a non-admin: approving or publishing is never allowed.
  IF (NEW.published AND NOT OLD.published)
     OR (NEW.submission_status = 'approved' AND OLD.submission_status IS DISTINCT FROM 'approved')
     OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
     OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at THEN
    RAISE EXCEPTION 'Only administrators can approve or publish blog posts'
      USING ERRCODE = '42501';
  END IF;

  -- Content changes go back to review (counters such as views are untouched).
  IF ROW(NEW.title, NEW.excerpt, NEW.content, NEW.cover_image, NEW.slug,
         NEW.category_id, NEW.tags, NEW.seo_title, NEW.seo_description)
     IS DISTINCT FROM
     ROW(OLD.title, OLD.excerpt, OLD.content, OLD.cover_image, OLD.slug,
         OLD.category_id, OLD.tags, OLD.seo_title, OLD.seo_description) THEN
    NEW.published := false;
    NEW.published_at := NULL;
    NEW.submission_status := 'pending';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enforce_blog_post_review() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_blog_post_review ON public.blog_posts;
CREATE TRIGGER enforce_blog_post_review
BEFORE INSERT OR UPDATE ON public.blog_posts
FOR EACH ROW EXECUTE FUNCTION public.enforce_blog_post_review();

-- ---------------------------------------------------------------------------
-- 4. user_api_keys.base_url
-- ---------------------------------------------------------------------------
REVOKE UPDATE (base_url) ON public.user_api_keys FROM authenticated, anon;

CREATE OR REPLACE FUNCTION public.guard_user_api_key_base_url()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(auth.role(), '') IN ('anon', 'authenticated') THEN
    IF (TG_OP = 'INSERT' AND NEW.base_url IS NOT NULL)
       OR (TG_OP = 'UPDATE' AND NEW.base_url IS DISTINCT FROM OLD.base_url AND NEW.base_url IS NOT NULL) THEN
      RAISE EXCEPTION 'Custom provider URLs are not allowed' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_user_api_key_base_url() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS guard_user_api_key_base_url ON public.user_api_keys;
CREATE TRIGGER guard_user_api_key_base_url
BEFORE INSERT OR UPDATE ON public.user_api_keys
FOR EACH ROW EXECUTE FUNCTION public.guard_user_api_key_base_url();
