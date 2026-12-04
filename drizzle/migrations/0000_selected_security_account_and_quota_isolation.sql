CREATE OR REPLACE FUNCTION public.can_inspect_security_user(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user_id IS NOT NULL AND (
    COALESCE(auth.role(), '') = 'service_role'
    OR (auth.uid() IS NOT NULL AND (
      auth.uid() = _user_id OR EXISTS (
        SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid()
        AND r.role IN ('admin'::public.app_role, 'super_admin'::public.app_role)
      )
    ))
  );
$$;
REVOKE ALL ON FUNCTION public.can_inspect_security_user(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_inspect_security_user(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN public.can_inspect_security_user(_user_id) THEN EXISTS (
    SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role
  ) ELSE false END;
$$;
-- Public-read policies still call this helper. Anonymous callers always receive
-- false; preserving this grant prevents public plan/content reads from failing.
REVOKE ALL ON FUNCTION public.has_role(uuid,public.app_role) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_role(uuid,public.app_role) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_permission(_user_id uuid, _permission text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN public.can_inspect_security_user(_user_id) THEN (
    EXISTS (SELECT 1 FROM public.user_roles ur JOIN public.rbac_permissions p ON p.role = ur.role
      WHERE ur.user_id = _user_id AND p.permission_key = _permission AND p.granted = true)
    OR public.has_role(_user_id, 'admin')
  ) ELSE false END;
$$;
REVOKE ALL ON FUNCTION public.has_permission(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_permission(uuid,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_paid_feature(_user_id uuid, _feature text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN public.can_inspect_security_user(_user_id) THEN EXISTS (
    SELECT 1 FROM public.user_subscriptions s
    JOIN public.subscription_plans p ON p.tier = s.plan_tier AND p.active = true
    WHERE s.user_id = _user_id AND s.status = 'active'
      AND (s.expires_at IS NULL OR s.expires_at > now())
      AND CASE _feature WHEN 'illustrations' THEN p.allow_illustrations
        WHEN 'pdf' THEN p.allow_pdf WHEN 'audio' THEN p.allow_audio ELSE false END = true
  ) ELSE false END;
$$;
REVOKE ALL ON FUNCTION public.has_paid_feature(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_paid_feature(uuid,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_active_paddle_tier(_user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT tier FROM public.paddle_subscriptions
  WHERE public.can_inspect_security_user(_user_id) AND user_id = _user_id
    AND status IN ('active','trialing')
    AND (current_period_end IS NULL OR current_period_end > now())
  ORDER BY updated_at DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.get_active_paddle_tier(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_active_paddle_tier(uuid) TO authenticated, service_role;

CREATE UNIQUE INDEX IF NOT EXISTS usage_events_quota_resource_once
ON public.usage_events(event_type,resource_id)
WHERE event_type IN ('STORY_QUOTA_RECORDED','DOWNLOAD_QUOTA_RECORDED');

CREATE OR REPLACE FUNCTION public.protect_quota_timestamp()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF COALESCE(auth.role(), '') IN ('authenticated','anon') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.created_at := now();
    ELSIF NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Quota identity and timestamp are server controlled' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.protect_quota_timestamp() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.protect_quota_timestamp() TO service_role;

CREATE OR REPLACE FUNCTION public.record_quota_evidence()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.usage_events(user_id,event_type,resource_id,metadata,created_at)
  VALUES (NEW.user_id,TG_ARGV[0],NEW.id,jsonb_build_object('source','persisted_' || TG_TABLE_NAME),NEW.created_at)
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.record_quota_evidence() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_quota_evidence() TO service_role;

DROP TRIGGER IF EXISTS security_story_quota_timestamp ON public.ai_story_history;
CREATE TRIGGER security_story_quota_timestamp BEFORE INSERT OR UPDATE ON public.ai_story_history
FOR EACH ROW EXECUTE FUNCTION public.protect_quota_timestamp();
DROP TRIGGER IF EXISTS security_story_quota_evidence ON public.ai_story_history;
CREATE TRIGGER security_story_quota_evidence AFTER INSERT ON public.ai_story_history
FOR EACH ROW EXECUTE FUNCTION public.record_quota_evidence('STORY_QUOTA_RECORDED');
DROP TRIGGER IF EXISTS security_download_quota_timestamp ON public.download_history;
CREATE TRIGGER security_download_quota_timestamp BEFORE INSERT OR UPDATE ON public.download_history
FOR EACH ROW EXECUTE FUNCTION public.protect_quota_timestamp();
DROP TRIGGER IF EXISTS security_download_quota_evidence ON public.download_history;
CREATE TRIGGER security_download_quota_evidence AFTER INSERT ON public.download_history
FOR EACH ROW EXECUTE FUNCTION public.record_quota_evidence('DOWNLOAD_QUOTA_RECORDED');

-- Reconcile existing successful persistence counts without changing limits,
-- allocating credits, or creating a new credit ledger.
INSERT INTO public.usage_events(user_id,event_type,resource_id,metadata,created_at)
SELECT user_id,'STORY_QUOTA_RECORDED',id,jsonb_build_object('source','existing_story_history'),created_at
FROM public.ai_story_history ON CONFLICT DO NOTHING;
INSERT INTO public.usage_events(user_id,event_type,resource_id,metadata,created_at)
SELECT user_id,'DOWNLOAD_QUOTA_RECORDED',id,jsonb_build_object('source','existing_download_history'),created_at
FROM public.download_history ON CONFLICT DO NOTHING;

DO $$
DECLARE definition text;
BEGIN
  definition := pg_get_functiondef('public.check_story_quota(uuid)'::regprocedure);
  IF position('STORY_QUOTA_RECORDED' in definition) = 0 THEN
    definition := regexp_replace(definition, '\mBEGIN\M',
      E'BEGIN\n  IF NOT public.can_inspect_security_user(_user_id) THEN\n    RAISE EXCEPTION ''Unauthorized quota lookup'' USING ERRCODE = ''42501'';\n  END IF;');
    definition := replace(definition,'FROM public.ai_story_history','FROM public.usage_events');
    definition := replace(definition,'WHERE user_id = _user_id AND created_at',
      'WHERE user_id = _user_id AND event_type = ''STORY_QUOTA_RECORDED'' AND created_at');
    EXECUTE definition;
  END IF;
  definition := pg_get_functiondef('public.admin_assign_paid_plan(uuid,text)'::regprocedure);
  IF position('Self-assignment of paid plans is not permitted' in definition) = 0 THEN
    definition := regexp_replace(definition, '\mBEGIN\M',
      E'BEGIN\n  IF auth.uid() = _user_id THEN\n    RAISE EXCEPTION ''Self-assignment of paid plans is not permitted'' USING ERRCODE = ''42501'';\n  END IF;');
    EXECUTE definition;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.check_story_quota(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_story_quota(uuid) TO authenticated, service_role;

REVOKE INSERT ON public.batch_export_jobs FROM anon, authenticated;
DROP POLICY IF EXISTS "Users insert their own batch jobs" ON public.batch_export_jobs;

-- Regression checks operate on synthetic identities only and do not create
-- subscriptions, roles, users, orders, or paid transactions.
DO $$
DECLARE previous_claims text := current_setting('request.jwt.claims',true);
  own_id uuid := '00000000-0000-4000-8000-000000000001';
  foreign_id uuid := '00000000-0000-4000-8000-000000000002';
  denied boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',own_id)::text,true);
  IF NOT public.can_inspect_security_user(own_id) OR public.can_inspect_security_user(foreign_id) THEN
    RAISE EXCEPTION 'Caller isolation regression';
  END IF;
  IF public.has_role(foreign_id,'admin') OR public.has_permission(foreign_id,'manage_payments')
     OR public.has_paid_feature(foreign_id,'pdf') OR public.get_active_paddle_tier(foreign_id) IS NOT NULL THEN
    RAISE EXCEPTION 'Foreign authorization information regression';
  END IF;
  BEGIN PERFORM public.check_story_quota(foreign_id);
  EXCEPTION WHEN insufficient_privilege THEN denied := true; END;
  IF NOT denied THEN RAISE EXCEPTION 'Foreign quota was not rejected'; END IF;
  denied := false;
  BEGIN PERFORM public.admin_assign_paid_plan(own_id,'pro');
  EXCEPTION WHEN insufficient_privilege THEN denied := true; END;
  IF NOT denied THEN RAISE EXCEPTION 'Self-assignment was not rejected'; END IF;
  PERFORM set_config('request.jwt.claims','{"role":"anon"}',true);
  IF public.has_role(foreign_id,'admin') THEN RAISE EXCEPTION 'Anonymous role disclosure'; END IF;
  PERFORM set_config('request.jwt.claims',COALESCE(previous_claims,''),true);
END;
$$;