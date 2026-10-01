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
    -- Idempotent replay: nothing paid to downgrade; never touches credits.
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