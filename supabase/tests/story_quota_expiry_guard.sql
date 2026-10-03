-- Story quota expiry guard rollback-only matrix. Ends with RAISE EXCEPTION => full rollback.
DO $$
DECLARE
  u uuid := '5ca24009-8dc0-4d8a-b65a-cdadfc25da5d'; -- e2e.parent (active parent)
  f uuid := 'f21163b6-2531-4db1-8a80-962f2e1e53a8'; -- free test user
  adm uuid := '73dd66ce-372b-4476-b015-e539952c2aac';
  r jsonb; out text := ''; lim text;
BEGIN
  r := check_story_quota(u);
  out := out || format('A %s;', CASE WHEN r->>'tier'='parent' AND (r->>'monthly_limit')::int=30 AND (r->>'daily_limit')::int=7 THEN 'PASS' ELSE 'FAIL '||r::text END);
  UPDATE user_subscriptions SET expires_at = now() - interval '1 minute' WHERE user_id=u AND status='active';
  r := check_story_quota(u);
  out := out || format('B %s;', CASE WHEN r->>'tier'='free' AND (r->>'monthly_limit')::int=1 THEN 'PASS' ELSE 'FAIL '||r::text END);
  r := check_story_quota(f);
  out := out || format('C %s;', CASE WHEN r->>'tier'='free' AND (r->>'monthly_limit')::int=1 AND (r->>'daily_limit')::int=3 THEN 'PASS' ELSE 'FAIL '||r::text END);
  r := check_story_quota(adm);
  out := out || format('D %s;', CASE WHEN r->>'unlimited'='true' THEN 'PASS' ELSE 'FAIL '||r::text END);
  DELETE FROM user_roles WHERE user_id=f;
  INSERT INTO user_roles(user_id,role) VALUES (f,'super_admin');
  r := check_story_quota(f);
  out := out || format('E %s;', CASE WHEN r->>'unlimited'='true' THEN 'PASS' ELSE 'FAIL '||r::text END);
  DELETE FROM user_roles WHERE user_id=f;
  UPDATE user_credits SET balance = 0 WHERE user_id=u;
  r := check_story_quota(u);
  out := out || format('F %s;', CASE WHEN r ? 'allowed' AND r->>'tier'='free' AND (r->>'allowed')::boolean = ((r->>'daily_used')::int<3 AND (r->>'monthly_used')::int<1) THEN 'PASS' ELSE 'FAIL '||r::text END);
  SELECT string_agg(tier||'='||monthly_story_limit||'/'||daily_story_limit, ',' ORDER BY price_usd) INTO lim FROM subscription_plans WHERE active;
  out := out || format('G %s;', CASE WHEN lim='free=1/3,parent=30/7,growth=100/15,pro=999/100' THEN 'PASS' ELSE 'FAIL '||lim END);
  RAISE EXCEPTION 'ROLLBACK_RESULTS %', out;
END $$;
