-- Phase 4B1.1 rollback-only scenarios for public.can_read_story_image
BEGIN;
DO $$
DECLARE
  owner uuid := '2213224c-34c4-4a15-996a-84ae613d5fec';
  other uuid := gen_random_uuid();
  adm uuid;
  legacy text := '2213224c-34c4-4a15-996a-84ae613d5fec/b0994a94-a0a0-4562-beeb-efbe6a9387cb/page-1.png';
  canon text := 'stories/b0994a94-a0a0-4562-beeb-efbe6a9387cb/illustrations/page-1.png';
  forged text;
BEGIN
  forged := other::text || '/b0994a94-a0a0-4562-beeb-efbe6a9387cb/page-1.png';
  ASSERT public.can_read_story_image(owner, canon), 'canonical owner';
  ASSERT NOT public.can_read_story_image(other, canon), 'canonical other';
  ASSERT public.can_read_story_image(owner, legacy), 'legacy owner';
  ASSERT NOT public.can_read_story_image(other, legacy), 'legacy other';
  ASSERT NOT public.can_read_story_image(other, forged), 'forged legacy userId';
  ASSERT NOT public.can_read_story_image(NULL, legacy), 'anon';
  ASSERT NOT public.can_read_story_image(owner, 'junk/../x.png'), 'malformed';
  ASSERT NOT public.can_read_story_image(owner, 'stories/notauuid/illustrations/p.png'), 'malformed canonical';
  SELECT user_id INTO adm FROM public.user_roles WHERE role IN ('admin','super_admin') LIMIT 1;
  IF adm IS NOT NULL THEN ASSERT public.can_read_story_image(adm, legacy), 'admin'; END IF;
END $$;
ROLLBACK;
