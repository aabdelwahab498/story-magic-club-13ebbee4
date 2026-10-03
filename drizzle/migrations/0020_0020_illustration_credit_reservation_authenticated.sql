CREATE OR REPLACE FUNCTION public.consume_illustration_batch_credits(_user_id uuid, _story_id text, _amount integer)
 RETURNS TABLE(success boolean, balance integer, charged boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_balance integer;
  v_role text := coalesce(auth.role(), '');
  v_uid uuid := auth.uid();
  v_story_uuid uuid;
BEGIN
  IF _user_id IS NULL OR _amount IS NULL OR _amount <= 0 OR _story_id IS NULL OR length(_story_id) = 0 THEN
    RAISE EXCEPTION 'invalid_illustration_batch_charge';
  END IF;

  IF _story_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_story_uuid := _story_id::uuid;
  END IF;

  IF v_role <> 'service_role' THEN
    IF v_uid IS NULL THEN
      RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
    END IF;
    IF _user_id <> v_uid THEN
      RAISE EXCEPTION 'user_mismatch' USING ERRCODE = '42501';
    END IF;
    IF _amount <> 5 THEN
      RAISE EXCEPTION 'invalid_illustration_batch_amount';
    END IF;
    IF v_story_uuid IS NULL OR NOT (
      EXISTS (SELECT 1 FROM public.story_requests sr WHERE sr.id = v_story_uuid AND sr.user_id = v_uid)
      OR EXISTS (SELECT 1 FROM public.ai_story_history h WHERE h.id = v_story_uuid AND h.user_id = v_uid)
    ) THEN
      RAISE EXCEPTION 'story_not_owned' USING ERRCODE = '42501';
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_user_id::text || ':' || _story_id, 0));

  SELECT ic.balance INTO v_balance FROM public.illustration_credits ic WHERE ic.user_id = _user_id;

  IF EXISTS (
    SELECT 1 FROM public.illustration_job_events e
    WHERE e.user_id = _user_id AND e.story_id = _story_id
      AND e.event = 'credit' AND e.status = 'charged'
  ) THEN
    RETURN QUERY SELECT true, COALESCE(v_balance, 0), false;
    RETURN;
  END IF;

  UPDATE public.illustration_credits ic
  SET balance = ic.balance - _amount, updated_at = now()
  WHERE ic.user_id = _user_id AND ic.balance >= _amount
  RETURNING ic.balance INTO v_balance;

  IF NOT FOUND THEN
    SELECT ic.balance INTO v_balance FROM public.illustration_credits ic WHERE ic.user_id = _user_id;
    RETURN QUERY SELECT false, COALESCE(v_balance, 0), false;
    RETURN;
  END IF;

  INSERT INTO public.illustration_job_events(user_id, story_id, event, status, source, details)
  VALUES (_user_id, _story_id, 'credit', 'charged', 'atomic_batch_reservation',
          jsonb_build_object('amount', _amount, 'balance', v_balance));

  INSERT INTO public.usage_events(user_id, event_type, resource_id, metadata)
  VALUES (_user_id, 'ILLUSTRATION_JOB_STARTED', v_story_uuid,
          jsonb_build_object('amount', _amount, 'source', 'atomic_batch_reservation',
                             'story_id', _story_id, 'balance_after', v_balance));

  RETURN QUERY SELECT true, v_balance, true;
END;
$function$;

REVOKE ALL ON FUNCTION public.consume_illustration_batch_credits(uuid, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_illustration_batch_credits(uuid, text, integer) TO authenticated, service_role;