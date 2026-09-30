# Admin Commerce & Fulfillment — Frontend ↔ Backend Core Contract Matrix

Status legend: **present** (verified route in Backend Core), **missing** (no route found), **unverified** (exists only as a Supabase direct path today).
Inspection basis: `backend-core/src/**/**.controller.ts` in this workspace (only `admin/subscriptions`, `subscriptions/plans`, `media/*` found) and current admin pages.
Frontend client: `src/api/adminCommerce.api.ts` — every entry `implemented: false`, throws `CommerceNotConnectedError` without network calls.

| Feature | Current frontend source | Expected endpoint | Request / Response | Status | Security expectations |
|---|---|---|---|---|---|
| Commerce overview KPIs | none | `GET /admin/commerce/overview` | → `CommerceOverview` incl. `lastSyncedAt` | missing | admin/owner RBAC; aggregates only |
| List orders | `AdminOrdersPage` (Supabase `orders` select) | `GET /admin/commerce/orders?status=&q=` | → `CommerceOrder[]` | missing | RBAC; server-priced items |
| Order detail | `AdminOrdersPage` (`order_items`, `order_notifications`) | `GET /admin/commerce/orders/:id` | → `CommerceOrder` + audit | missing | RBAC |
| Manual payment list/review | `AdminPaymentsPage` (Supabase `manual_payment_requests`) | via orders list, `payment.status` | — | unverified | signed receipt URL ≤1h |
| Provider-verified evidence | `AdminSubscriptionsPage` (`paddle_webhook_events`) | inside `payment` object | `providerVerified`, `providerTransactionRef` | missing | webhook signature + amount/currency reconcile |
| Verify payment | none | `POST /admin/commerce/orders/:id/payment/verify` | → `CommerceOrder` | missing | RBAC; audit actor/time |
| Approve / Reject | `approve_manual_payment` / `reject_manual_payment` RPCs; `orders.update` | `POST .../approve`, `POST .../reject {reason}` | → `CommerceOrder`; reject requires reason | unverified (RPC) / missing | RBAC; audit |
| Idempotent fulfill order/items | none | `POST /admin/commerce/orders/:id/fulfill {itemIds}` + `Idempotency-Key` | → `{items:[{itemId,status,error,idempotentReplay}]}` | missing | re-verify payment+approval+RBAC; no double grant; 409 on conflict |
| Customer entitlements | none | `GET /admin/commerce/entitlements?email=` | → `CourseEntitlement[]` | missing | never return public bucket URLs |
| Grant/revoke course | none | `POST /admin/commerce/entitlements/:id/revoke` | — | missing | owner/admin only; audit |
| Subscriptions & usage | `AdminSubscriptionsPage` (`user_subscriptions`); `GET /admin/subscriptions` | `GET /admin/commerce/subscriptions` | → `SubscriptionRecord[]` | partially present (analytics only) | server-reported quota |
| Renew/extend/suspend | none | `POST /admin/commerce/subscriptions/:userId/{renew,extend,suspend,reinstate}` | — | missing | requires verified payment for renew; audit |
| Signed asset access | none | `GET /me/courses/:id/access` | → short-lived signed URL | missing | per-user authz |
| Notification status/retry | `order_notifications` select | `POST /admin/commerce/notifications/:id/resend` | — | missing | resend must NOT regrant |
| Full audit | `AdminAuditLogsPage` | `GET /admin/commerce/audit` | → `CommerceAuditEvent[]` | missing | actor, action, target, time, safe metadata |

## Direct Supabase writes to migrate (left working, not replaced)
- `src/pages/admin/AdminOrdersPage.tsx` lines ~153, ~208: `orders.update(...)` status/fulfillment from the browser.
- `src/lib/subscriptionApi.ts`: `updatePlan` (subscription_plans.update), `updatePaymentSettings`, approve/reject RPCs.
- `src/pages/admin/AdminPlansPage.tsx` / `AdminProductsPage.tsx`: catalog writes.

## Backend Core requirements (for Antigravity)
1. Commerce module under `/api/v2/admin/commerce/*`, guarded by Supabase Bearer JWT + RBAC (`admin`, `super_admin`/owner share permissions; no distributor role).
2. Orders store immutable server-priced line items and currency; payment state machine `pending → under_review → verified | rejected`; approval separate.
3. Fulfill endpoint: requires `Idempotency-Key`, re-verifies payment/approval/amount, grants plan entitlement (start/end/quota) and/or course entitlements per item, returns item-level results, writes audit, queues customer email; duplicate returns `idempotentReplay: true`.
4. Customer without account → claim invitation tied to verified email; item status `awaiting_account_claim`.
5. Course files served only via short-lived signed URLs from an authorized endpoint.
6. Notification resend never touches entitlements.
7. Business policy still to confirm: paid image/audio/regeneration limits, Free monthly reset, course access duration.

## V2 — Service Distribution Center (all `implemented: false`)

| Action | Method & path |
|---|---|
| Customer search (email/name/order) | GET `/admin/commerce/customers?q=` |
| Customer detail | GET `/admin/commerce/customers/:id` |
| Activate subscription | POST `/admin/commerce/customers/:id/subscription/activate` |
| Add quota / extend / suspend / reinstate / renew | POST `/admin/commerce/customers/:id/subscription/:action` |
| Grant course/workbook (reason, note, order ref) | POST `/admin/commerce/customers/:id/entitlements` |
| Revoke course | POST `/admin/commerce/entitlements/:id/revoke` |
| List invitations | GET `/admin/commerce/invitations` |
| Send / resend invitation (server creates token + email) | POST `/admin/commerce/invitations`, `/:id/resend` |
| Send customer email (payment, activation, course, invite, resend last) | POST `/admin/commerce/customers/:id/emails` |

## V3 — Payment Methods & Settings (frontend only, all `implemented: false`)
Source: `src/api/paymentSettings.api.ts`.
| Endpoint | Purpose |
|---|---|
| GET /admin/commerce/payment-methods | Methods + backend-reported connection/webhook/last-check status |
| PATCH /admin/commerce/payment-methods/:id | Save safe display config & receiving bank accounts (audited) |
| POST /admin/commerce/payment-methods/:id/enable\|disable | Toggle (audited; existing orders untouched) |
| PATCH /admin/commerce/payment-methods/order | Display order |
| POST /admin/commerce/payment-methods/:id/test | Gateway test connection (button shown only when implemented) |
| GET /commerce/checkout/payment-methods?amount&currency&country&productType | Customer checkout: enabled+supported methods only |
| GET /admin/commerce/payments/stats | Operational counts incl. ACH awaiting settlement, discrepancies, refunds |
Security: Paymob/Paddle secrets provisioned server-side only; backend issues order references and checkout/invoice URLs; redirects are not proof of payment; ACH not confirmed on initiation; existing payments keep the account snapshot they were issued; Owner/Admin RBAC; all changes logged by Backend Core.
