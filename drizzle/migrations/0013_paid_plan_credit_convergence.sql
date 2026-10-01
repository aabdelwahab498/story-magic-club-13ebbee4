-- PAID-001: paid plan illustration-credit convergence (Policy A, replay-safe)

-- 1) Idempotency ledger: one allocation per genuine fulfillment event
CREATE TABLE IF NOT EXISTS public.plan_credit_fulfillments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  plan_tier text NOT NULL,
  allocation integer NOT NULL,
  source text NOT NULL,
  source_ref text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_credit_fulfillments_source_ref_key UNIQUE (source, source_ref)
);
CREATE INDEX IF NOT EXISTS plan_credit_fulfillments_user_id_idx ON public.plan_credit_fulfillments(user_id);

GRANT SELECT ON public.plan_credit_fulfillments TO authenticated;
GRANT ALL ON public.plan_credit_fulfillments TO service_role;
ALTER TABLE public.plan_credit_fulfillments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins can read plan credit fulfillments"
  ON public.plan_credit_fulfillments FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'super_admin'));

-- 2) Canonical effective-plan resolver: Paddle first, then newest active manual/user subscription, else free
CREATE OR REPLACE FUNCTION public.resolve_effective_plan_tier(_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    public.get_active_paddle_tier(_user_id),
    (SELECT s.plan_tier FROM public.user_subscriptions s
      WHERE s.user_id = _user_id AND s.status = 'active'
        AND (s.expires_at IS NULL OR s.expires_at > now())
      ORDER BY s.created_at DESC LIMIT 1),
    'free'
  );
$$;
REVOKE EXECUTE ON FUNCTION public.resolve_effective_plan_tier(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_effective_plan_tier(uuid) TO service_role;

-- 3) Canonical allocation (Policy A: REPLACE balance, once per source/source_ref)
CREATE OR REPLACE FUNCTION public.apply_plan_credit_allocation(
  _user_id uuid, _plan_tier text, _source text, _source_ref text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_alloc integer;
  v_resets boolean;
  v_fid uuid;
BEGIN
  IF _user_id IS NULL OR _plan_tier IS NULL OR _source IS NULL OR _source_ref IS NULL THEN
    RAISE EXCEPTION 'apply_plan_credit_allocation: invalid input';
  END IF;

  SELECT p.illustration_credits, p.credits_reset_monthly INTO v_alloc, v_resets
    FROM public.subscription_plans p
   WHERE p.tier = _plan_tier AND p.active = true
   ORDER BY p.updated_at DESC LIMIT 1;

  IF v_alloc IS NULL THEN
    RAISE EXCEPTION 'apply_plan_credit_allocation: no active plan for tier %', _plan_tier;
  END IF;

  INSERT INTO public.plan_credit_fulfillments (user_id, plan_tier, allocation, source, source_ref)
  VALUES (_user_id, _plan_tier, v_alloc, _source, _source_ref)
  ON CONFLICT (source, source_ref) DO NOTHING
  RETURNING id INTO v_fid;

  IF v_fid IS NULL THEN
    RETURN jsonb_build_object('applied', false, 'duplicate', true);
  END IF;

  INSERT INTO public.illustration_credits (user_id, balance, monthly_allocation, lifetime_only, last_reset_at, updated_at)
  VALUES (_user_id, v_alloc,
          CASE WHEN v_resets THEN v_alloc ELSE 0 END,
          NOT COALESCE(v_resets, false), now(), now())
  ON CONFLICT (user_id) DO UPDATE
    SET balance = EXCLUDED.balance,
        monthly_allocation = EXCLUDED.monthly_allocation,
        lifetime_only = EXCLUDED.lifetime_only,
        last_reset_at = now(),
        updated_at = now();

  RETURN jsonb_build_object('applied', true, 'plan_tier', _plan_tier, 'balance', v_alloc);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.apply_plan_credit_allocation(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_plan_credit_allocation(uuid, text, text, text) TO service_role;

-- 4) Manual approval: subscription + credits in one transaction
CREATE OR REPLACE FUNCTION public.approve_manual_payment(_request_id uuid, _months integer DEFAULT 1)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_req public.manual_payment_requests%ROWTYPE;
  v_sub_id uuid;
  v_expires_at timestamptz;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only admins can approve payments';
  END IF;

  SELECT * INTO v_req FROM public.manual_payment_requests WHERE id = _request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment request not found'; END IF;
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Payment request already %', v_req.status;
  END IF;

  v_expires_at := now() + (_months || ' months')::interval;

  UPDATE public.user_subscriptions
     SET status = 'superseded', updated_at = now()
   WHERE user_id = v_req.user_id AND status = 'active';

  INSERT INTO public.user_subscriptions (user_id, plan_tier, status, starts_at, expires_at, payment_method, payment_request_id)
  VALUES (v_req.user_id, v_req.plan_tier, 'active', now(), v_expires_at, v_req.method, v_req.id)
  RETURNING id INTO v_sub_id;

  -- Policy A credit convergence; raises (rolling back the whole approval) if plan is missing.
  PERFORM public.apply_plan_credit_allocation(v_req.user_id, v_req.plan_tier, 'manual_payment', v_req.id::text);

  UPDATE public.manual_payment_requests
     SET status = 'approved', reviewed_by = auth.uid(), reviewed_at = now(), updated_at = now()
   WHERE id = _request_id;

  RETURN v_sub_id;
END;
$function$;

-- 5) Missing-row branch uses the user's effective plan
CREATE OR REPLACE FUNCTION public.consume_illustration_credits(_user_id uuid, _amount integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_balance INT;
DECLARE v_init INT;
DECLARE v_resets BOOLEAN;
BEGIN
  IF _user_id IS NULL OR _amount IS NULL OR _amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'reason', 'invalid_input');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.illustration_credits WHERE user_id = _user_id) THEN
    SELECT p.illustration_credits, p.credits_reset_monthly INTO v_init, v_resets
      FROM public.subscription_plans p
     WHERE p.tier = public.resolve_effective_plan_tier(_user_id) AND p.active = true
     ORDER BY p.updated_at DESC
     LIMIT 1;

    IF v_init IS NULL THEN
      SELECT p.illustration_credits, p.credits_reset_monthly INTO v_init, v_resets
        FROM public.subscription_plans p
       WHERE p.tier = 'free' AND p.active = true
       ORDER BY p.updated_at DESC
       LIMIT 1;
    END IF;

    INSERT INTO public.illustration_credits (user_id, balance, monthly_allocation, lifetime_only, last_reset_at)
    VALUES (_user_id, COALESCE(v_init, 10),
            CASE WHEN COALESCE(v_resets, false) THEN COALESCE(v_init, 10) ELSE 0 END,
            NOT COALESCE(v_resets, false), now())
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  UPDATE public.illustration_credits
     SET balance = balance - _amount, updated_at = now()
   WHERE user_id = _user_id AND balance >= _amount
   RETURNING balance INTO v_balance;

  IF v_balance IS NULL THEN
    SELECT balance INTO v_balance FROM public.illustration_credits WHERE user_id = _user_id;
    RETURN jsonb_build_object('success', false, 'reason', 'insufficient_credits', 'balance', COALESCE(v_balance, 0));
  END IF;

  RETURN jsonb_build_object('success', true, 'balance', v_balance);
END;
$function$;

-- 6) Scheduled daily reset: same eligibility, allocation read from effective plan when it resets monthly
CREATE OR REPLACE FUNCTION public.reset_monthly_credits()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  affected integer;
BEGIN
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
      AND ic.monthly_allocation > 0
      AND ic.lifetime_only = false
      AND (ic.last_reset_at IS NULL OR ic.last_reset_at < now() - interval '30 days');
  GET DIAGNOSTICS affected = ROW_COUNT;
  RETURN affected;
END;
$function$;

-- 7) Unscheduled manual reset uses the canonical resolver
CREATE OR REPLACE FUNCTION public.reset_monthly_illustration_credits()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_count INT;
BEGIN
  WITH active AS (
    SELECT ic.user_id, p.illustration_credits
      FROM public.illustration_credits ic
      JOIN public.subscription_plans p
        ON p.tier = public.resolve_effective_plan_tier(ic.user_id)
       AND p.active = true AND p.credits_reset_monthly = true
  )
  UPDATE public.illustration_credits ic
     SET balance = a.illustration_credits,
         monthly_allocation = a.illustration_credits,
         lifetime_only = false,
         last_reset_at = now(),
         updated_at = now()
    FROM active a
   WHERE ic.user_id = a.user_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;
