CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_free_credits integer;
BEGIN
  INSERT INTO public.profiles (user_id, display_name, preferred_language)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'display_name', split_part(NEW.email, '@', 1)),
    COALESCE(NEW.raw_user_meta_data ->> 'preferred_language', 'en')
  )
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, 'user')
  ON CONFLICT DO NOTHING;

  -- Starting illustration balance comes from the active Free plan (safe fallback 10).
  SELECT p.illustration_credits INTO v_free_credits
    FROM public.subscription_plans p
   WHERE p.tier = 'free' AND p.active = true
   ORDER BY p.updated_at DESC
   LIMIT 1;

  INSERT INTO public.illustration_credits (user_id, balance, monthly_allocation, lifetime_only, last_reset_at)
  VALUES (NEW.id, COALESCE(v_free_credits, 10), 0, true, now())
  ON CONFLICT (user_id) DO NOTHING;

  -- Ensure every user has an active free subscription (enables downloads)
  INSERT INTO public.user_subscriptions (user_id, plan_tier, status, starts_at)
  SELECT NEW.id, 'free', 'active', now()
  WHERE NOT EXISTS (
    SELECT 1 FROM public.user_subscriptions WHERE user_id = NEW.id AND status = 'active'
  );

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.consume_illustration_credits(_user_id uuid, _amount integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_balance INT;
DECLARE v_free_credits INT;
BEGIN
  IF _user_id IS NULL OR _amount IS NULL OR _amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'reason', 'invalid_input');
  END IF;

  -- Missing-row initial balance comes from the active Free plan (safe fallback 10).
  SELECT p.illustration_credits INTO v_free_credits
    FROM public.subscription_plans p
   WHERE p.tier = 'free' AND p.active = true
   ORDER BY p.updated_at DESC
   LIMIT 1;

  -- Ensure a row exists
  INSERT INTO public.illustration_credits (user_id, balance, monthly_allocation, lifetime_only, last_reset_at)
  VALUES (_user_id, COALESCE(v_free_credits, 10), 0, true, now())
  ON CONFLICT (user_id) DO NOTHING;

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