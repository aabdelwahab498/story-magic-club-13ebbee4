-- ADMIN-PLAN-001 rollback-only matrix. Always ends with RAISE EXCEPTION => full rollback.
DO $$
DECLARE
  admin_id uuid := '73dd66ce-372b-4476-b015-e539952c2aac';
  u uuid := 'f21163b6-2531-4db1-8a80-962f2e1e53a8';
  r jsonb; r2 jsonb; out text := ''; n int; b int; ma int; ok boolean;
  a_parent int; a_growth int; a_pro int; pt0 int; mp0 int; ref1 text;
  PROCEDURE_DUMMY int;
BEGIN
  SELECT illustration_credits INTO a_parent FROM subscription_plans WHERE tier='parent' AND active;
  SELECT illustration_credits INTO a_growth FROM subscription_plans WHERE tier='growth' AND active;
  SELECT illustration_credits INTO a_pro FROM subscription_plans WHERE tier='pro' AND active;
  SELECT count(*) INTO pt0 FROM payment_transactions; SELECT count(*) INTO mp0 FROM manual_payment_requests;

  -- 1 anon
  PERFORM set_config('request.jwt.claims','{"role":"anon"}',true);
  BEGIN PERFORM admin_assign_paid_plan(u,'parent'); out:=out||'T1 FAIL;'; EXCEPTION WHEN others THEN out:=out||'T1 PASS;'; END;
  -- 2 regular user (incl. spoofed claim)
  PERFORM set_config('request.jwt.claims', json_build_object('sub',u,'role','authenticated','app_role','admin')::text,true);
  BEGIN PERFORM admin_assign_paid_plan(u,'pro'); out:=out||'T2 FAIL;'; EXCEPTION WHEN others THEN out:=out||'T2 PASS;'; END;

  PERFORM set_config('request.jwt.claims', json_build_object('sub',admin_id,'role','authenticated')::text,true);
  -- 7,8 free / unknown
  BEGIN PERFORM admin_assign_paid_plan(u,'free'); out:=out||'T7 FAIL;'; EXCEPTION WHEN others THEN out:=out||'T7 PASS;'; END;
  BEGIN PERFORM admin_assign_paid_plan(u,'gold'); out:=out||'T8 FAIL;'; EXCEPTION WHEN others THEN out:=out||'T8 PASS;'; END;
  BEGIN PERFORM admin_assign_paid_plan(gen_random_uuid(),'parent'); out:=out||'Tmissing FAIL;'; EXCEPTION WHEN others THEN out:=out||'Tmissing PASS;'; END;
  -- 9 inactive
  UPDATE subscription_plans SET active=false WHERE tier='growth';
  BEGIN PERFORM admin_assign_paid_plan(u,'growth'); out:=out||'T9 FAIL;'; EXCEPTION WHEN others THEN out:=out||'T9 PASS;'; END;
  UPDATE subscription_plans SET active=true WHERE tier='growth';

  -- 3/4/5 Free -> X (reset to free between via PAID-002 immediate downgrade)
  r := admin_assign_paid_plan(u,'parent');
  SELECT balance,monthly_allocation INTO b,ma FROM illustration_credits WHERE user_id=u;
  out:=out||format('T3 %s;', CASE WHEN r->>'changed'='true' AND resolve_effective_plan_tier(u)='parent' AND b=a_parent AND ma=a_parent THEN 'PASS' ELSE 'FAIL' END);
  -- 15/16 replay
  UPDATE illustration_credits SET balance=5 WHERE user_id=u;
  r2 := admin_assign_paid_plan(u,'parent');
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  SELECT count(*) INTO n FROM user_subscriptions WHERE user_id=u AND status='active';
  out:=out||format('T15 %s;T16 %s;', CASE WHEN b=5 AND r2->>'changed'='false' THEN 'PASS' ELSE 'FAIL' END,
                   CASE WHEN n=1 AND r2->>'assignment_ref'=r->>'assignment_ref' THEN 'PASS' ELSE 'FAIL' END);
  ref1 := r->>'assignment_ref';
  -- 10/13/14 Parent -> Growth replace (balance 5 is not added)
  r := admin_assign_paid_plan(u,'growth');
  SELECT balance,monthly_allocation INTO b,ma FROM illustration_credits WHERE user_id=u;
  SELECT count(*) INTO n FROM user_subscriptions WHERE user_id=u AND status='active';
  out:=out||format('T10 %s;T13 %s;T14 %s;', CASE WHEN resolve_effective_plan_tier(u)='growth' AND r->>'previous_plan'='parent' AND n=1 THEN 'PASS' ELSE 'FAIL' END,
    CASE WHEN b=a_growth AND ma=a_growth THEN 'PASS' ELSE 'FAIL' END, CASE WHEN b<>a_growth+5 THEN 'PASS' ELSE 'FAIL' END);
  -- 11/12 Growth -> Pro
  r := admin_assign_paid_plan(u,'pro');
  SELECT count(*) INTO n FROM user_subscriptions WHERE user_id=u AND status='active';
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out:=out||format('T11 %s;T12 %s;', CASE WHEN resolve_effective_plan_tier(u)='pro' AND b=a_pro THEN 'PASS' ELSE 'FAIL' END,
    CASE WHEN n=1 AND NOT EXISTS(SELECT 1 FROM user_subscriptions WHERE user_id=u AND status='active' AND plan_tier='free') THEN 'PASS' ELSE 'FAIL' END);
  -- 17 later reassignment to Parent after intervening plan -> new ref, credits applied
  r := admin_assign_paid_plan(u,'parent');
  SELECT balance INTO b FROM illustration_credits WHERE user_id=u;
  out:=out||format('T17 %s;', CASE WHEN r->>'changed'='true' AND r->>'assignment_ref'<>ref1 AND b=a_parent THEN 'PASS' ELSE 'FAIL' END);
  -- 23 PAID-002 downgrade still works, then 4 Free -> Growth, 5 via super_admin Free -> Pro
  PERFORM admin_downgrade_subscription(u,'immediate','test');
  ok := resolve_effective_plan_tier(u)='free';
  out:=out||format('T23 %s;', CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END);
  r := admin_assign_paid_plan(u,'growth');
  SELECT count(*) INTO n FROM user_subscriptions WHERE user_id=u AND status='active';
  out:=out||format('T4 %s;', CASE WHEN r->>'previous_plan'='free' AND resolve_effective_plan_tier(u)='growth' AND n=1 THEN 'PASS' ELSE 'FAIL' END);
  PERFORM admin_downgrade_subscription(u,'immediate','test');
  r := admin_assign_paid_plan(u,'pro');
  out:=out||format('T5 %s;', CASE WHEN r->>'previous_plan'='free' AND resolve_effective_plan_tier(u)='pro' THEN 'PASS' ELSE 'FAIL' END);
  -- 18/19 audit with actor = auth.uid()
  SELECT count(*) INTO n FROM ai_audit_logs WHERE action LIKE 'subscription.admin_assign%' AND actor_id=admin_id AND before->>'user_id'=u::text AND created_at>=now();
  out:=out||format('T18 %s;T19 %s;', CASE WHEN n>=7 THEN 'PASS' ELSE 'FAIL' END, CASE WHEN n>=7 THEN 'PASS' ELSE 'FAIL' END);
  -- 6 super_admin only (strip admin from target-free actor: give super_admin to u, target admin)
  INSERT INTO user_roles(user_id,role) VALUES (u,'super_admin') ON CONFLICT DO NOTHING;
  PERFORM set_config('request.jwt.claims', json_build_object('sub',u,'role','authenticated')::text,true);
  r := admin_assign_paid_plan(admin_id,'parent');
  out:=out||format('T6 %s;', CASE WHEN resolve_effective_plan_tier(admin_id)='parent' THEN 'PASS' ELSE 'FAIL' END);
  -- 20/21
  SELECT count(*) INTO n FROM payment_transactions; out:=out||format('T20 %s;', CASE WHEN n=pt0 THEN 'PASS' ELSE 'FAIL' END);
  SELECT count(*) INTO n FROM manual_payment_requests; out:=out||format('T21 %s;', CASE WHEN n=mp0 THEN 'PASS' ELSE 'FAIL' END);
  -- 22 PAID-001 duplicate source_ref still no-op
  r := apply_plan_credit_allocation(u,'parent','admin_plan_assignment',ref1);
  out:=out||format('T22 %s;', CASE WHEN r->>'duplicate'='true' THEN 'PASS' ELSE 'FAIL' END);
  RAISE EXCEPTION 'ROLLBACK_RESULTS %', out;
END $$;
