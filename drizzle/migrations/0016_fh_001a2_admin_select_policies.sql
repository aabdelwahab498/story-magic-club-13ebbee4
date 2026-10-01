-- FH-001A2-DB: least-privilege, SELECT-only admin/super_admin platform reads for Backend Admin analytics.
CREATE POLICY "Admins read all usage_events" ON public.usage_events FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role) OR public.has_role(auth.uid(), 'super_admin'::app_role));
CREATE POLICY "Admins read all credit_transactions" ON public.credit_transactions FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role) OR public.has_role(auth.uid(), 'super_admin'::app_role));
CREATE POLICY "Admins read all payment_transactions" ON public.payment_transactions FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role) OR public.has_role(auth.uid(), 'super_admin'::app_role));
CREATE POLICY "Admins read ai_usage_costs" ON public.ai_usage_costs FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role) OR public.has_role(auth.uid(), 'super_admin'::app_role));
-- Existing admin SELECT already covers 'admin'; add super_admin parity (read only).
CREATE POLICY "Super admins read all profiles" ON public.profiles FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role));
CREATE POLICY "Super admins read all roles" ON public.user_roles FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role));
CREATE POLICY "Super admins read all subscriptions" ON public.user_subscriptions FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::app_role));