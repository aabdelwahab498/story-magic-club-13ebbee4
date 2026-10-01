-- PAID-002 rollback-only lifecycle scenarios. Always raises at the end: nothing commits.
DO $$
DECLARE
  u uuid; s uuid; r jsonb; b int; ma int; lo boolean; n int; t text; out text := '';
  a_free int; a_parent int; admin_id uuid; tier text;
BEGIN
  SELECT illustration_credits INTO a_free FROM subscription_plans WHERE tier='free' AND active;
  SELECT illustration_credits INTO a_parent FROM subscription_plans WHERE tier='parent' AND active;
  SELECT user_id INTO admin_id FROM user_roles WHERE role='admin' LIMIT 1;

  -- T1 Parent cancel-at-period-end remains Parent before end
  u := gen_random_uuid();
  INSERT INTO user_subscriptions(user_id,plan_tier,status,expires_at,cancel_at_period_end)
    VALUES (u,'parent','active',now()+interval '5 days',true);
  out := out || format('T1 %s;', CASE WHEN resolve_effective_plan_tier(u)='parent' THEN 'PASS' ELSE 'FAIL' END);

  -- T2/T3/T4 Parent/Growth/Pro after end -> Free with one active Free row
  FOREACH tier IN ARRAY ARRAY['parent','growth','pro'] LOOP
    u := gen_random_uuid();
    INSERT INTO illustration_credits(user_id,balance,monthly_allocation,lifetime_only) VALUES (u,50,80,false);
    INSERT INTO user_subscriptions(user_id,plan_tier,status,starts_at,expires_at)
      VALUES (u,tier,'active',now()-interval '31 days',now()-interval '1 minute');
    PERFORM expire_due_subscriptions();
    SELECT count(*) INTO n FROM user_subscriptions WHERE user_id=u AND status='active' AND plan_tier='free';
    SELECT balance,monthly_allocation,lifetime_only INTO b,ma,lo FROM illustration_credits WHERE user_id=u;
    out := out || format('T-%s-after-end %s;', tier,
      CASE WHEN resolve_effective_plan_tier(u)='free' AND n=1 AND b=a_free AND ma=0 AND lo THEN 'PASS' ELSE 'FAIL' END);
  END LOOP;

  -- T5/T6 already-expired user without Free row; rerun is idempotent
  u := gen_random_uuid();
  INSERT INTO user_subscriptions(user_id,plan_tier,status,expires_at) VALUES (u,'parent','expired',now()-interval '1 day');
  PERFORM converge_user_to_free(u,'test_expiry','x-'||u);
  UPDATE illustration_credits SET balance=3 WHERE user_id=u;
  PERFORM converge_user_to_free(u,'test_expiry','x-'||u);
  PERFORM expire_due_subscriptions();
  SELECT count(*) INTO n FROM user_subscriptions WHERE user_id=u AND status='active';
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T5 %s;T6 %s;', CASE WHEN n=1 THEN 'PASS' ELSE 'FAIL' END, CASE WHEN n=1 AND b=3 THEN 'PASS' ELSE 'FAIL' END);

  -- Admin context
  PERFORM set_config('request.jwt.claims', json_build_object('sub',admin_id,'role','authenticated')::text, true);

  -- T7/T8/T9/T10/T11 immediate admin downgrade
  FOREACH tier IN ARRAY ARRAY['parent','growth','pro'] LOOP
    u := gen_random_uuid();
    INSERT INTO illustration_credits(user_id,balance,monthly_allocation,lifetime_only) VALUES (u,70,80,false);
    INSERT INTO user_subscriptions(user_id,plan_tier,status,expires_at) VALUES (u,tier,'active',now()+interval '20 days') RETURNING id INTO s;
    r := admin_downgrade_subscription(u,'immediate','test');
    SELECT balance,lifetime_only INTO b,lo FROM illustration_credits WHERE user_id=u;
    SELECT status INTO t FROM user_subscriptions WHERE id=s;
    out := out || format('T-admin-%s %s;', tier,
      CASE WHEN resolve_effective_plan_tier(u)='free' AND t='superseded' AND b=a_free AND lo THEN 'PASS' ELSE 'FAIL' END);
  END LOOP;
  UPDATE illustration_credits SET balance=2 WHERE user_id=u;
  r := admin_downgrade_subscription(u,'immediate','replay');
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  SELECT count(*) INTO n FROM user_subscriptions WHERE user_id=u AND status='active';
  out := out || format('T11 %s;', CASE WHEN b=2 AND n=1 AND NOT (r->>'applied')::bool THEN 'PASS' ELSE 'FAIL' END);

  -- T12 end-of-period admin downgrade keeps paid; no credit change
  u := gen_random_uuid();
  INSERT INTO illustration_credits(user_id,balance,monthly_allocation,lifetime_only) VALUES (u,40,80,false);
  INSERT INTO user_subscriptions(user_id,plan_tier,status,expires_at) VALUES (u,'parent','active',now()+interval '9 days');
  PERFORM admin_downgrade_subscription(u,'period_end',NULL);
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T12 %s;', CASE WHEN resolve_effective_plan_tier(u)='parent' AND b=40 THEN 'PASS' ELSE 'FAIL' END);

  -- T13 Paddle cancel-at-period-end remains paid
  u := gen_random_uuid();
  INSERT INTO paddle_subscriptions(user_id,paddle_subscription_id,tier,status,current_period_end,cancel_at_period_end)
    VALUES (u,'sub_t_'||u,'parent','active',now()+interval '3 days',true);
  PERFORM expire_due_subscriptions();
  out := out || format('T13 %s;', CASE WHEN resolve_effective_plan_tier(u)='parent' THEN 'PASS' ELSE 'FAIL' END);

  -- T14/T15 Paddle final cancel -> Free; replay no duplicate, no regrant
  UPDATE paddle_subscriptions SET status='canceled' WHERE user_id=u;
  PERFORM converge_user_to_free(u,'paddle_end','sub_t_'||u);
  UPDATE illustration_credits SET balance=1 WHERE user_id=u;
  PERFORM converge_user_to_free(u,'paddle_end','sub_t_'||u);
  PERFORM expire_due_subscriptions();
  SELECT count(*) INTO n FROM user_subscriptions WHERE user_id=u AND status='active' AND plan_tier='free';
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T14 %s;T15 %s;', CASE WHEN resolve_effective_plan_tier(u)='free' THEN 'PASS' ELSE 'FAIL' END,
    CASE WHEN n=1 AND b=1 THEN 'PASS' ELSE 'FAIL' END);

  -- T16 monthly reset before paid end -> paid allocation; T17 after end -> Free (no paid reset)
  u := gen_random_uuid();
  INSERT INTO illustration_credits(user_id,balance,monthly_allocation,lifetime_only,last_reset_at) VALUES (u,5,a_parent,false,now()-interval '31 days');
  INSERT INTO user_subscriptions(user_id,plan_tier,status,expires_at,cancel_at_period_end) VALUES (u,'parent','active',now()+interval '2 days',true);
  PERFORM reset_monthly_credits();
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T16 %s;', CASE WHEN b=a_parent THEN 'PASS' ELSE 'FAIL' END);
  UPDATE user_subscriptions SET expires_at=now()-interval '1 minute' WHERE user_id=u;
  UPDATE illustration_credits SET last_reset_at=now()-interval '31 days' WHERE user_id=u;
  PERFORM reset_monthly_credits();
  SELECT balance,lifetime_only INTO b,lo FROM illustration_credits WHERE user_id=u;
  out := out || format('T17 %s;', CASE WHEN b=a_free AND lo THEN 'PASS' ELSE 'FAIL' END);

  -- T19 historical row preserved (expired, not deleted)
  SELECT count(*) INTO n FROM user_subscriptions WHERE user_id=u AND plan_tier='parent' AND status='expired';
  out := out || format('T19 %s;', CASE WHEN n=1 THEN 'PASS' ELSE 'FAIL' END);

  -- T18 regular user cannot invoke admin downgrade
  PERFORM set_config('request.jwt.claims', json_build_object('sub',gen_random_uuid(),'role','authenticated')::text, true);
  BEGIN
    PERFORM admin_downgrade_subscription(u,'immediate',NULL);
    out := out || 'T18 FAIL;';
  EXCEPTION WHEN OTHERS THEN out := out || 'T18 PASS;';
  END;

  -- T20 PAID-001 replay still a no-op
  u := gen_random_uuid();
  PERFORM apply_plan_credit_allocation(u,'parent','test','p1-'||u);
  r := apply_plan_credit_allocation(u,'parent','test','p1-'||u);
  out := out || format('T20 %s;', CASE WHEN (r->>'duplicate')::bool THEN 'PASS' ELSE 'FAIL' END);

  RAISE EXCEPTION 'ROLLBACK_ONLY RESULTS: %', out;
END $$;
