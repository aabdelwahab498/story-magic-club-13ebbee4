-- PAID-001 rollback-only database scenario test.
-- Runs every scenario inside one DO block and ALWAYS raises at the end, so
-- nothing is committed. The raised message carries the PASS/FAIL summary.
DO $$
DECLARE
  u uuid; r jsonb; b int; ma int; out text := '';
  a_free int; a_parent int; a_growth int; a_pro int;
  admin_id uuid; req uuid; sub_id uuid; ok boolean;
BEGIN
  SELECT illustration_credits INTO a_free   FROM subscription_plans WHERE tier='free'   AND active;
  SELECT illustration_credits INTO a_parent FROM subscription_plans WHERE tier='parent' AND active;
  SELECT illustration_credits INTO a_growth FROM subscription_plans WHERE tier='growth' AND active;
  SELECT illustration_credits INTO a_pro    FROM subscription_plans WHERE tier='pro'    AND active;

  -- 1 Free(6) -> Parent replaces balance
  u := gen_random_uuid();
  INSERT INTO illustration_credits(user_id,balance) VALUES (u,6);
  PERFORM apply_plan_credit_allocation(u,'parent','test','e1-'||u);
  SELECT balance,monthly_allocation INTO b,ma FROM illustration_credits WHERE user_id=u;
  out := out || format('T1 %s;', CASE WHEN b=a_parent AND ma=a_parent THEN 'PASS' ELSE 'FAIL '||b END);
  -- 4 Parent -> Growth, 6 Growth -> Pro (new events)
  PERFORM apply_plan_credit_allocation(u,'growth','test','e2-'||u);
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T4 %s;', CASE WHEN b=a_growth THEN 'PASS' ELSE 'FAIL' END);
  PERFORM apply_plan_credit_allocation(u,'pro','test','e3-'||u);
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T6/T8 %s;', CASE WHEN b=a_pro THEN 'PASS' ELSE 'FAIL' END);
  -- 7 replay after consumption is a no-op
  UPDATE illustration_credits SET balance=balance-100 WHERE user_id=u;
  r := apply_plan_credit_allocation(u,'pro','test','e3-'||u);
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T7 %s;', CASE WHEN b=a_pro-100 AND (r->>'duplicate')::bool THEN 'PASS' ELSE 'FAIL' END);

  -- 2,3,5 from fresh users
  u := gen_random_uuid(); INSERT INTO illustration_credits(user_id,balance) VALUES (u,10);
  PERFORM apply_plan_credit_allocation(u,'growth','test','g-'||u);
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T2 %s;', CASE WHEN b=a_growth THEN 'PASS' ELSE 'FAIL' END);
  u := gen_random_uuid(); INSERT INTO illustration_credits(user_id,balance) VALUES (u,10);
  PERFORM apply_plan_credit_allocation(u,'pro','test','p-'||u);
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T3 %s;', CASE WHEN b=a_pro THEN 'PASS' ELSE 'FAIL' END);
  u := gen_random_uuid(); INSERT INTO illustration_credits(user_id,balance) VALUES (u,a_parent);
  PERFORM apply_plan_credit_allocation(u,'pro','test','pp-'||u);
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T5 %s;', CASE WHEN b=a_pro THEN 'PASS' ELSE 'FAIL' END);

  -- 9-12 missing row initializes from effective plan (consume 10)
  u := gen_random_uuid(); INSERT INTO user_subscriptions(user_id,plan_tier,status) VALUES (u,'parent','active');
  PERFORM consume_illustration_credits(u,10);
  SELECT balance,monthly_allocation INTO b,ma FROM illustration_credits WHERE user_id=u;
  out := out || format('T9 %s;', CASE WHEN b=a_parent-10 AND ma=a_parent THEN 'PASS' ELSE 'FAIL' END);
  u := gen_random_uuid(); INSERT INTO user_subscriptions(user_id,plan_tier,status) VALUES (u,'growth','active');
  PERFORM consume_illustration_credits(u,10);
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T10 %s;', CASE WHEN b=a_growth-10 THEN 'PASS' ELSE 'FAIL' END);
  u := gen_random_uuid(); INSERT INTO user_subscriptions(user_id,plan_tier,status) VALUES (u,'pro','active');
  PERFORM consume_illustration_credits(u,10);
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T11 %s;', CASE WHEN b=a_pro-10 THEN 'PASS' ELSE 'FAIL' END);
  u := gen_random_uuid();
  PERFORM consume_illustration_credits(u,10);
  SELECT balance,monthly_allocation INTO b,ma FROM illustration_credits WHERE user_id=u;
  out := out || format('T12 %s;', CASE WHEN b=a_free-10 AND ma=0 THEN 'PASS' ELSE 'FAIL' END);

  -- 13 manual approval converges subscription + credits; repeat approval blocked
  SELECT user_id INTO admin_id FROM user_roles WHERE role='admin' LIMIT 1;
  PERFORM set_config('request.jwt.claims', json_build_object('sub',admin_id,'role','authenticated')::text, true);
  u := gen_random_uuid();
  INSERT INTO illustration_credits(user_id,balance) VALUES (u,6);
  INSERT INTO user_subscriptions(user_id,plan_tier,status) VALUES (u,'free','active');
  INSERT INTO manual_payment_requests(user_id,plan_tier,amount,currency,method,status)
    VALUES (u,'parent',450,'EGP','instapay','pending') RETURNING id INTO req;
  sub_id := approve_manual_payment(req,1);
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  ok := (SELECT plan_tier='parent' FROM user_subscriptions WHERE id=sub_id) AND b=a_parent;
  out := out || format('T13 %s;', CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END);
  UPDATE illustration_credits SET balance=1 WHERE user_id=u;
  BEGIN
    PERFORM approve_manual_payment(req,1);
    out := out || 'T13b FAIL;';
  EXCEPTION WHEN others THEN
    SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
    out := out || format('T13b %s;', CASE WHEN b=1 THEN 'PASS' ELSE 'FAIL' END);
  END;

  -- 14 failed allocation rolls back whole approval
  u := gen_random_uuid();
  INSERT INTO user_subscriptions(user_id,plan_tier,status) VALUES (u,'free','active');
  INSERT INTO manual_payment_requests(user_id,plan_tier,amount,currency,method,status)
    VALUES (u,'parent',450,'EGP','instapay','pending') RETURNING id INTO req;
  BEGIN
    -- simulate allocation failure: parent plan unavailable at approval time
    UPDATE subscription_plans SET active=false WHERE tier='parent';
    PERFORM approve_manual_payment(req,1);
    out := out || 'T14 FAIL;';
  EXCEPTION WHEN others THEN
    ok := (SELECT count(*)=1 FROM user_subscriptions WHERE user_id=u AND status='active' AND plan_tier='free')
      AND (SELECT status='pending' FROM manual_payment_requests WHERE id=req);
    out := out || format('T14 %s;', CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END);
  END;

  -- 15 paid monthly reset uses effective plan; 16 free row untouched
  u := gen_random_uuid();
  INSERT INTO user_subscriptions(user_id,plan_tier,status) VALUES (u,'growth','active');
  INSERT INTO illustration_credits(user_id,balance,monthly_allocation,lifetime_only,last_reset_at)
    VALUES (u,3,a_parent,false,now()-interval '31 days');
  PERFORM reset_monthly_credits();
  SELECT balance,monthly_allocation INTO b,ma FROM illustration_credits WHERE user_id=u;
  out := out || format('T15 %s;', CASE WHEN b=a_growth AND ma=a_growth THEN 'PASS' ELSE 'FAIL' END);
  u := gen_random_uuid();
  INSERT INTO user_subscriptions(user_id,plan_tier,status) VALUES (u,'free','active');
  INSERT INTO illustration_credits(user_id,balance,monthly_allocation,lifetime_only,last_reset_at)
    VALUES (u,4,0,true,now()-interval '60 days');
  PERFORM reset_monthly_credits();
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out := out || format('T16 %s;', CASE WHEN b=4 THEN 'PASS' ELSE 'FAIL' END);

  RAISE EXCEPTION 'ROLLBACK_ONLY_RESULTS: %', out;
END $$;
