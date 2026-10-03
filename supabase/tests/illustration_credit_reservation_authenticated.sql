-- Rollback-only tests for 0020_illustration_credit_reservation_authenticated.
-- Everything runs in one DO block that ends with RAISE EXCEPTION, so all writes roll back.
DO $$
DECLARE
  g uuid := '29ab27d0-5bad-4669-81e7-6b4697713917';   -- e2e.growth
  other_story text := '766081d4-5540-4747-96e0-9d2209a133b3'; -- owned by e2e.parent
  s uuid;
  r record;
  n_ev int; n_us int; b int; rows_upd int;
  out text := '';
BEGIN
  INSERT INTO story_requests(user_id, reading_level, theme, sel_goal)
  VALUES (g, 'beginner', 'test', 'test') RETURNING id INTO s;
  UPDATE illustration_credits SET balance = 80 WHERE user_id = g;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', g, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);

  -- A
  SELECT * INTO r FROM consume_illustration_batch_credits(g, s::text, 5);
  PERFORM set_config('role', 'postgres', true);
  SELECT count(*) INTO n_ev FROM illustration_job_events WHERE user_id=g AND story_id=s::text AND event='credit' AND status='charged';
  SELECT count(*) INTO n_us FROM usage_events WHERE user_id=g AND resource_id=s AND event_type='ILLUSTRATION_JOB_STARTED' AND metadata->>'source'='atomic_batch_reservation' AND (metadata->>'amount')::int=5;
  out := out || format('A success=%s charged=%s balance=%s events=%s usage=%s | ', r.success, r.charged, r.balance, n_ev, n_us);
  PERFORM set_config('role', 'authenticated', true);

  -- B
  SELECT * INTO r FROM consume_illustration_batch_credits(g, s::text, 5);
  PERFORM set_config('role', 'postgres', true);
  SELECT balance INTO b FROM illustration_credits WHERE user_id=g;
  SELECT count(*) INTO n_ev FROM illustration_job_events WHERE user_id=g AND story_id=s::text AND event='credit' AND status='charged';
  SELECT count(*) INTO n_us FROM usage_events WHERE user_id=g AND resource_id=s AND event_type='ILLUSTRATION_JOB_STARTED';
  out := out || format('B success=%s charged=%s balance=%s(db %s) events=%s usage=%s | ', r.success, r.charged, r.balance, b, n_ev, n_us);
  PERFORM set_config('role', 'authenticated', true);

  -- C
  BEGIN PERFORM consume_illustration_batch_credits('5ca24009-8dc0-4d8a-b65a-cdadfc25da5d', s::text, 5); out := out || 'C NOT rejected | ';
  EXCEPTION WHEN OTHERS THEN out := out || 'C rejected: ' || SQLERRM || ' | '; END;
  -- D
  BEGIN PERFORM consume_illustration_batch_credits(g, s::text, 1); out := out || 'D NOT rejected | ';
  EXCEPTION WHEN OTHERS THEN out := out || 'D rejected: ' || SQLERRM || ' | '; END;
  -- E
  BEGIN PERFORM consume_illustration_batch_credits(g, other_story, 5); out := out || 'E NOT rejected | ';
  EXCEPTION WHEN OTHERS THEN out := out || 'E rejected: ' || SQLERRM || ' | '; END;

  -- F
  PERFORM set_config('role', 'postgres', true);
  UPDATE illustration_credits SET balance = 3 WHERE user_id = g;
  INSERT INTO story_requests(user_id, reading_level, theme, sel_goal) VALUES (g,'beginner','test','test') RETURNING id INTO s;
  PERFORM set_config('role', 'authenticated', true);
  SELECT * INTO r FROM consume_illustration_batch_credits(g, s::text, 5);
  PERFORM set_config('role', 'postgres', true);
  SELECT count(*) INTO n_us FROM usage_events WHERE user_id=g AND resource_id=s;
  out := out || format('F success=%s charged=%s balance=%s usage=%s | ', r.success, r.charged, r.balance, n_us);

  -- G
  PERFORM set_config('role', 'authenticated', true);
  BEGIN
    UPDATE illustration_credits SET balance = 9999 WHERE user_id = g;
    GET DIAGNOSTICS rows_upd = ROW_COUNT;
    out := out || format('G rows_updated=%s', rows_upd);
  EXCEPTION WHEN OTHERS THEN out := out || 'G blocked: ' || SQLERRM; END;
  PERFORM set_config('role', 'postgres', true);

  RAISE EXCEPTION 'ROLLBACK_ONLY %', out;
END $$;
