-- PAID-002: subscription lifecycle convergence (cancel-at-period-end, expiry -> Free, admin downgrade)
ALTER TABLE public.user_subscriptions
  ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS canceled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_reason text;

-- At most one active Free row per user.
CREATE UNIQUE INDEX IF NOT EXISTS user_subscriptions_one_active_free
  ON public.user_subscriptions (user_id) WHERE status = 'active' AND plan_tier = 'free';

-- Canonical Free fallback. No-op while any paid entitlement is effective.
CREATE OR REPLACE FUNCTION public.converge_user_to_free(_user_id uuid, _source text, _source_ref text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_tier text;
  v_free_created boolean := false;
  v_credit jsonb := NULL;
BEGIN
  IF _user_id IS NULL OR _source IS NULL OR _source_ref IS NULL THEN
    RAISE EXCEPTION 'converge_user_to_free: invalid input';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('najmah_sub_lifecycle'), hashtext(_user_id::text));

  -- Close manual paid rows whose paid period has ended.
  UPDATE public.user_subscriptions
     SET status = 'expired', updated_at = now()
   WHERE user_id = _user_id AND status = 'active' AND plan_tier <> 'free'
     AND expires_at IS NOT NULL AND expires_at <= now();

  v_tier := public.resolve_effective_plan_tier(_user_id);
  IF v_tier <> 'free' THEN
    RETURN jsonb_build_object('converged', false, 'reason', 'paid_entitlement_effective', 'tier', v_tier);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.user_subscriptions
                  WHERE user_id = _user_id AND status = 'active' AND plan_tier = 'free') THEN
    INSERT INTO public.user_subscriptions (user_id, plan_tier, status, starts_at, payment_method)
    VALUES (_user_id, 'free', 'active', now(), 'lifecycle_fallback')
    ON CONFLICT DO NOTHING;
    v_free_created := FOUND;
  END IF;

  -- Free credit semantics once per lifecycle event (idempotent via plan_credit_fulfillments).
  v_credit := public.apply_plan_credit_allocation(_user_id, 'free', _source, _source_ref);

  RETURN jsonb_build_object('converged', true, 'free_created', v_free_created, 'credit', v_credit);
END;
$$;
REVOKE ALL ON FUNCTION public.converge_user_to_free(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.converge_user_to_free(uuid, text, text) TO service_role;

-- Expiry: manual subs past expires_at, and Paddle subs whose entitlement ended.
CREATE OR REPLACE FUNCTION public.expire_due_subscriptions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_count integer := 0; r record;
BEGIN
  FOR r IN
    SELECT id, user_id FROM public.user_subscriptions
     WHERE status = 'active' AND plan_tier <> 'free'
       AND expires_at IS NOT NULL AND expires_at < now()
  LOOP
    UPDATE public.user_subscriptions SET status = 'expired', updated_at = now() WHERE id = r.id;
    PERFORM public.converge_user_to_free(r.user_id, 'subscription_expiry', r.id::text);
    v_count := v_count + 1;
  END LOOP;

  FOR r IN
    SELECT ps.user_id, ps.paddle_subscription_id FROM public.paddle_subscriptions ps
     WHERE ps.tier <> 'free'
       AND (ps.status NOT IN ('active','trialing','past_due','paused')
            OR (ps.current_period_end IS NOT NULL AND ps.current_period_end <= now()))
       AND NOT EXISTS (SELECT 1 FROM public.plan_credit_fulfillments f
                        WHERE f.source = 'paddle_end' AND f.source_ref = ps.paddle_subscription_id)
  LOOP
    PERFORM public.converge_user_to_free(r.user_id, 'paddle_end', r.paddle_subscription_id);
  END LOOP;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.expire_due_subscriptions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_due_subscriptions() TO service_role;

-- Daily reset job now expires first so ended paid users get Free semantics, not a paid reset.
CREATE OR REPLACE FUNCTION public.reset_monthly_credits()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE affected integer;
BEGIN
  PERFORM public.expire_due_subscriptions();
  UPDATE public.illustration_credits AS ic
    SET balance = COALESCE(ep.illustration_credits, ic.monthly_allocation),
        monthly_allocation = COALESCE(ep.illustration_credits, ic.monthly_allocation),
        last_reset_at = now(),
        updated_at = now()
    FROM (
      SELECT c.user_id,
             (SELECT p.illustration_credits FROM public.subscription_plans p
               WHERE p.tier = public.resolve_effective_plan_tier(c.user_id)
                 AND p.active = true AND p.credits_reset_monthly = true
               ORDER BY p.updated_at DESC LIMIT 1) AS illustration_credits
        FROM public.illustration_credits c
    ) ep
    WHERE ep.user_id = ic.user_id
      AND ep.illustration_credits IS NOT NULL
      AND ic.monthly_allocation > 0
      AND ic.lifetime_only = false
      AND (ic.last_reset_at IS NULL OR ic.last_reset_at < now() - interval '30 days');
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$$;

-- Customer: cancel own manual subscription at period end (no credit change).
CREATE OR REPLACE FUNCTION public.request_subscription_cancellation()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_id uuid; v_end timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT id, expires_at INTO v_id, v_end FROM public.user_subscriptions
   WHERE user_id = auth.uid() AND status = 'active' AND plan_tier <> 'free'
     AND expires_at IS NOT NULL AND expires_at > now()
   ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF v_id IS NULL THEN RAISE EXCEPTION 'No cancellable paid subscription'; END IF;
  UPDATE public.user_subscriptions
     SET cancel_at_period_end = true,
         canceled_at = COALESCE(canceled_at, now()),
         cancel_reason = COALESCE(cancel_reason, 'customer_cancel'),
         updated_at = now()
   WHERE id = v_id;
  INSERT INTO public.subscription_events (user_id, event_type, metadata)
  VALUES (auth.uid(), 'cancel_at_period_end', jsonb_build_object('subscription_id', v_id, 'ends_at', v_end));
  RETURN jsonb_build_object('subscription_id', v_id, 'ends_at', v_end);
END;
$$;
REVOKE ALL ON FUNCTION public.request_subscription_cancellation() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_subscription_cancellation() TO authenticated;

-- Admin: explicit downgrade, 'immediate' or 'period_end'.
CREATE OR REPLACE FUNCTION public.admin_downgrade_subscription(_user_id uuid, _mode text, _reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_sub public.user_subscriptions%ROWTYPE; v_res jsonb;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only admins can downgrade subscriptions';
  END IF;
  IF _mode NOT IN ('immediate','period_end') THEN
    RAISE EXCEPTION 'Mode must be immediate or period_end';
  END IF;
  IF public.get_active_paddle_tier(_user_id) IS NOT NULL THEN
    RAISE EXCEPTION 'Paddle-managed subscription: cancel it in Paddle; the webhook will converge the account';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('najmah_sub_lifecycle'), hashtext(_user_id::text));

  SELECT * INTO v_sub FROM public.user_subscriptions
   WHERE user_id = _user_id AND status = 'active' AND plan_tier <> 'free'
   ORDER BY created_at DESC LIMIT 1 FOR UPDATE;

  IF NOT FOUND THEN
    -- Idempotent replay: already Free; ensure representation without regranting.
    v_res := public.converge_user_to_free(_user_id, 'admin_downgrade_noop', _user_id::text);
    RETURN jsonb_build_object('applied', false, 'reason', 'already_free');
  END IF;

  IF _mode = 'period_end' THEN
    IF v_sub.expires_at IS NULL THEN
      RAISE EXCEPTION 'Subscription has no end date; use immediate downgrade explicitly';
    END IF;
    UPDATE public.user_subscriptions
       SET cancel_at_period_end = true, canceled_at = COALESCE(canceled_at, now()),
           cancel_reason = COALESCE(_reason, 'admin_period_end'), updated_at = now()
     WHERE id = v_sub.id;
  ELSE
    UPDATE public.user_subscriptions
       SET status = 'superseded', canceled_at = now(),
           cancel_reason = COALESCE(_reason, 'admin_immediate'), updated_at = now()
     WHERE id = v_sub.id;
    v_res := public.converge_user_to_free(_user_id, 'admin_downgrade', v_sub.id::text);
  END IF;

  INSERT INTO public.ai_audit_logs (actor_id, action, entity_type, entity_id, before, after)
  VALUES (auth.uid(), 'subscription.downgrade.' || _mode, 'user_subscription', v_sub.id,
          jsonb_build_object('plan_tier', v_sub.plan_tier, 'status', v_sub.status, 'expires_at', v_sub.expires_at),
          jsonb_build_object('mode', _mode, 'reason', _reason, 'result', v_res));

  RETURN jsonb_build_object('applied', true, 'mode', _mode, 'subscription_id', v_sub.id, 'result', v_res);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_downgrade_subscription(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_downgrade_subscription(uuid, text, text) TO authenticated;