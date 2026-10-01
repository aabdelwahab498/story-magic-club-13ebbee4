# Supabase / Edge Function Rules

- Service-role key only inside edge functions; every function validates `Authorization` via `auth.getUser()`, uses `_shared/cors.ts` and `_shared/rateLimit.ts` — no client-side privilege.
- User input passes `_shared/moderation.ts` before AI calls; AI-heavy functions charge via `_shared/quota.ts`; errors return `{ success:false, code, message }` — consistent safety and billing.
- Credit/user-data actions log to `ai_audit_logs` — auditability.
- Paid picture credits: every plan activation calls `apply_plan_credit_allocation` (Policy A replace, idempotent via `plan_credit_fulfillments`), plan from `resolve_effective_plan_tier` — one replay-safe path for manual, Paddle, recovery and reset.
- Subscription end/downgrade: always converge via `converge_user_to_free` (one active Free row, Free credits once per event ref); admin downgrade only via `admin_downgrade_subscription` — single idempotent lifecycle path.
- Admin paid-plan assignment: only via `admin_assign_paid_plan(_user_id,_plan_tier)` (admin/super_admin from auth.uid(), parent|growth|pro, Policy A via `apply_plan_credit_allocation` source `admin_plan_assignment` ref = new subscription id) — never grant_credits or fake payments.
