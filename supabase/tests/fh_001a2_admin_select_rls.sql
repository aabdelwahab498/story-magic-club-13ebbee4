-- FH-001A2-DB rollback-only RLS matrix. Always ends with RAISE EXCEPTION => full rollback.
DO $$
DECLARE
  admin_id uuid := '73dd66ce-372b-4476-b015-e539952c2aac';
  user_id_ uuid := 'f21163b6-2531-4db1-8a80-962f2e1e53a8';
  sa_id uuid;
  r text := '';
  n int; total_ct int; total_ue int;
  ok boolean;
BEGIN
  -- fixture rows (rolled back): one usage_event + credit_transaction owned by admin (i.e. "other user" for regular)
  INSERT INTO public.usage_events(user_id, feature_slug) VALUES (admin_id, 'fh_test');
  INSERT INTO public.credit_transactions(user_id, amount, type) VALUES (admin_id, -1, 'USAGE');
  SELECT count(*) INTO total_ue FROM public.usage_events;
  SELECT count(*) INTO total_ct FROM public.credit_transactions;
  -- super_admin fixture: temporarily grant super_admin to the regular test user? No - use a separate synthetic check below.

  -- 1 anon
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  SET LOCAL ROLE anon;
  SELECT count(*) INTO n FROM public.usage_events; r := r || ' T1_anon_ue=' || n;
  SELECT count(*) INTO n FROM public.credit_transactions; r := r || ' anon_ct=' || n;
  RESET ROLE;

  -- 2,3,9 regular user
  PERFORM set_config('request.jwt.claims', json_build_object('sub',user_id_,'role','authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO n FROM public.usage_events WHERE user_id <> user_id_; r := r || ' T2_user_other_ue=' || n;
  SELECT count(*) INTO n FROM public.credit_transactions WHERE user_id <> user_id_; r := r || ' T3_user_other_ct=' || n;
  SELECT count(*) INTO n FROM public.credit_transactions WHERE user_id = user_id_; r := r || ' T9_user_own_ct=' || n;
  SELECT count(*) INTO n FROM public.payment_transactions WHERE user_id <> user_id_; r := r || ' user_other_pt=' || n;
  SELECT count(*) INTO n FROM public.ai_usage_costs; r := r || ' user_aicost=' || n;
  -- 10 spoof: claim admin role in JWT payload; has_role reads user_roles, not claims
  PERFORM set_config('request.jwt.claims', json_build_object('sub',user_id_,'role','authenticated','app_role','admin','user_role','super_admin')::text, true);
  SELECT count(*) INTO n FROM public.usage_events WHERE user_id <> user_id_; r := r || ' T10_spoof_other_ue=' || n;
  RESET ROLE;

  -- 4,5,7,8 admin
  PERFORM set_config('request.jwt.claims', json_build_object('sub',admin_id,'role','authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO n FROM public.usage_events; r := r || ' T4_admin_ue=' || n || '/' || total_ue;
  SELECT count(*) INTO n FROM public.credit_transactions; r := r || ' T5_admin_ct=' || n || '/' || total_ct;
  UPDATE public.usage_events SET feature_slug='x' WHERE feature_slug='fh_test'; GET DIAGNOSTICS n = ROW_COUNT; r := r || ' T7_admin_update_ue=' || n;
  UPDATE public.credit_transactions SET amount=0 WHERE type='USAGE' AND user_id=admin_id; GET DIAGNOSTICS n = ROW_COUNT; r := r || ' T7_admin_update_ct=' || n;
  DELETE FROM public.usage_events; GET DIAGNOSTICS n = ROW_COUNT; r := r || ' T8_admin_delete_ue=' || n;
  DELETE FROM public.credit_transactions; GET DIAGNOSTICS n = ROW_COUNT; r := r || ' T8_admin_delete_ct=' || n;
  RESET ROLE;

  -- 6 super_admin: give regular test user super_admin INSIDE this rolled-back txn
  INSERT INTO public.user_roles(user_id, role) VALUES (user_id_, 'super_admin');
  PERFORM set_config('request.jwt.claims', json_build_object('sub',user_id_,'role','authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT count(*) INTO n FROM public.usage_events; r := r || ' T6_sa_ue=' || n || '/' || total_ue;
  SELECT count(*) INTO n FROM public.credit_transactions; r := r || ' T6_sa_ct=' || n || '/' || total_ct;
  SELECT count(*) INTO n FROM public.profiles; r := r || ' T6_sa_profiles=' || n;
  SELECT count(*) INTO n FROM public.user_subscriptions; r := r || ' T6_sa_subs=' || n;
  RESET ROLE;

  RAISE EXCEPTION 'ROLLBACK_RESULT:%', r;
END $$;
