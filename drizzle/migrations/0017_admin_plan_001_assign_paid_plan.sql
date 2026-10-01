-- ADMIN-PLAN-001: canonical admin paid-plan assignment (not a payment event).
-- Allow super_admin through the self-insert guard (admins were already allowed).
CREATE OR REPLACE FUNCTION public.guard_user_subscription_self_insert()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF current_setting('role', true) = 'service_role'
     OR auth.role() = 'service_role'
     OR auth.uid() IS NULL
     OR public.has_role(auth.uid(), 'admin')
     OR public.has_role(auth.uid(), 'super_admin') THEN
    RETURN NEW;
  END IF;
  IF NEW.plan_tier <> 'free' OR NEW.status <> 'active'
     OR NEW.expires_at IS NOT NULL OR NEW.payment_request_id IS NOT NULL THEN
    RAISE EXCEPTION 'Only a free active subscription can be self-assigned';
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_subscriptions WHERE user_id = NEW.user_id AND status = 'active') THEN
    RAISE EXCEPTION 'An active subscription already exists';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_assign_paid_plan(_user_id uuid, _plan_tier text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_prev text;
  v_cur public.user_subscriptions%ROWTYPE;
  v_sub_id uuid;
  v_credit jsonb;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF NOT (public.has_role(v_actor, 'admin') OR public.has_role(v_actor, 'super_admin')) THEN
    RAISE EXCEPTION 'Only admins can assign plans' USING ERRCODE = '42501';
  END IF;
  IF _user_id IS NULL OR _plan_tier IS NULL OR _plan_tier NOT IN ('parent','growth','pro') THEN
    RAISE EXCEPTION 'Plan must be parent, growth or pro (use downgrade flows for free)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = _user_id) THEN
    RAISE EXCEPTION 'User not found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.subscription_plans WHERE tier = _plan_tier AND active = true) THEN
    RAISE EXCEPTION 'Plan % is not active', _plan_tier;
  END IF;
  IF public.get_active_paddle_tier(_user_id) IS NOT NULL THEN
    RAISE EXCEPTION 'Paddle-managed subscription: change it in Paddle';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('najmah_sub_lifecycle'), hashtext(_user_id::text));

  v_prev := public.resolve_effective_plan_tier(_user_id);

  SELECT * INTO v_cur FROM public.user_subscriptions
   WHERE user_id = _user_id AND status = 'active' AND plan_tier <> 'free'
     AND (expires_at IS NULL OR expires_at > now())
   ORDER BY created_at DESC LIMIT 1 FOR UPDATE;

  -- Replay / same effective plan: no new row, no credit refill.
  IF FOUND AND v_cur.plan_tier = _plan_tier THEN
    INSERT INTO public.ai_audit_logs (actor_id, action, entity_type, entity_id, before, after)
    VALUES (v_actor, 'subscription.admin_assign.noop', 'user_subscription', v_cur.id,
            jsonb_build_object('user_id', _user_id, 'plan', v_prev),
            jsonb_build_object('plan', _plan_tier, 'source', 'admin_plan_assignment', 'assignment_ref', v_cur.id, 'changed', false));
    RETURN jsonb_build_object('user_id', _user_id, 'previous_plan', v_prev, 'plan', _plan_tier,
                              'status', 'active', 'changed', false, 'assignment_ref', v_cur.id);
  END IF;

  UPDATE public.user_subscriptions
     SET status = 'superseded', canceled_at = COALESCE(canceled_at, now()),
         cancel_reason = COALESCE(cancel_reason, 'admin_plan_assignment'), updated_at = now()
   WHERE user_id = _user_id AND status = 'active';

  INSERT INTO public.user_subscriptions (user_id, plan_tier, status, starts_at, expires_at, payment_method)
  VALUES (_user_id, _plan_tier, 'active', now(), now() + interval '1 month', 'admin_assignment')
  RETURNING id INTO v_sub_id;

  -- Policy A (REPLACE) via PAID-001; idempotency key = (admin_plan_assignment, new subscription id).
  v_credit := public.apply_plan_credit_allocation(_user_id, _plan_tier, 'admin_plan_assignment', v_sub_id::text);

  INSERT INTO public.ai_audit_logs (actor_id, action, entity_type, entity_id, before, after)
  VALUES (v_actor, 'subscription.admin_assign', 'user_subscription', v_sub_id,
          jsonb_build_object('user_id', _user_id, 'plan', v_prev),
          jsonb_build_object('plan', _plan_tier, 'source', 'admin_plan_assignment', 'assignment_ref', v_sub_id,
                             'changed', true, 'credit', v_credit));

  RETURN jsonb_build_object('user_id', _user_id, 'previous_plan', v_prev, 'plan', _plan_tier,
                            'status', 'active', 'changed', true, 'assignment_ref', v_sub_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_assign_paid_plan(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_assign_paid_plan(uuid, text) TO authenticated, service_role;