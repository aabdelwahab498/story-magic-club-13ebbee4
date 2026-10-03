/**
 * Admin Commerce & Service Fulfillment — Backend Core (/api/v2) contract.
 *
 * NONE of these endpoints are confirmed to exist in Backend Core today.
 * Every entry is `implemented: false`; client functions throw
 * `CommerceNotConnectedError` WITHOUT calling the network, so the UI can show
 * an honest "Not yet connected" state and never fabricates success.
 * Flip `implemented` only after the route is verified on Backend Core.
 * See docs/frontend/ADMIN_COMMERCE_FRONTEND_CONTRACT_MATRIX.md.
 */
import { apiClient } from "./client";
import { supabase } from "@/integrations/supabase/client";
import { supabase } from "@/integrations/supabase/client";

export type PaymentReviewStatus = "pending" | "under_review" | "verified" | "rejected";
export type ApprovalStatus = "not_approved" | "approved" | "rejected";
export type ItemType = "subscription" | "course" | "workbook" | "digital" | "physical";
export type DeliveryStatus =
  | "not_started"
  | "queued"
  | "delivered"
  | "failed"
  | "awaiting_account_claim"
  | "revoked";

export interface OrderLineItem {
  id: string;
  type: ItemType;
  title: string;
  /** Server-priced, immutable. */
  unitPrice: number;
  currency: string;
  deliveryStatus: DeliveryStatus;
  deliveryError?: string | null;
  deliveredAt?: string | null;
  deliveredBy?: string | null;
}

export interface PaymentEvidence {
  method: string;
  status: PaymentReviewStatus;
  /** Trusted provider confirmation (e.g. webhook reconciled). Never a screenshot. */
  providerVerified: boolean;
  providerTransactionRef?: string | null;
  customerReference?: string | null;
  /** Short-lived signed URL issued by the backend. */
  receiptSignedUrl?: string | null;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  rejectionReason?: string | null;
}

export interface CommerceOrder {
  id: string;
  reference: string;
  customerEmail: string;
  createdAt: string;
  total: number;
  currency: string;
  items: OrderLineItem[];
  payment: PaymentEvidence;
  approval: { status: ApprovalStatus; by?: string | null; at?: string | null };
  /** Backend-computed; the UI never derives eligibility on its own. */
  eligibility: { canFulfill: boolean; reason?: string | null };
}

export interface CommerceOverview {
  paymentsToVerify: number;
  approvedAwaitingDelivery: number;
  fulfillmentErrors: number;
  activeSubscriptions: number;
  quotaExhausted: number;
  expiringSoon: number;
  courseOrders: number;
  failedNotifications: number;
  lastSyncedAt: string;
}

export interface FulfillmentItemResult {
  itemId: string;
  status: DeliveryStatus;
  error?: string | null;
  /** True when the backend recognised a duplicate request and granted nothing new. */
  idempotentReplay?: boolean;
}

export interface FulfillmentResult {
  orderId: string;
  items: FulfillmentItemResult[];
}

export interface SubscriptionRecord {
  userEmail: string;
  requestedPlan: string | null;
  activePlan: string;
  status: "active" | "quota_exhausted" | "expired" | "suspended" | "cancelled";
  startsAt: string | null;
  endsAt: string | null;
  quotaUsed: number;
  quotaLimit: number;
}

export interface CourseEntitlement {
  id: string;
  productTitle: string;
  customerEmail: string;
  sourceOrderReference: string | null;
  accessPolicy: "perpetual" | "time_limited" | "awaiting_policy";
  status: "active" | "revoked" | "refunded" | "awaiting_account_claim";
  /** Backend-issued secure viewer link. Public bucket URLs are never accepted. */
  secureAccessUrl?: string | null;
}

export interface CommerceAuditEvent {
  id: string;
  actor: string;
  action: string;
  target: string;
  at: string;
  notificationStatus?: "queued" | "sent" | "delivered" | "failed";
}

export interface EndpointContract {
  key: string;
  method: "GET" | "POST" | "PATCH";
  path: string;
  implemented: boolean;
}

export const COMMERCE_ENDPOINTS = {
  overview: { key: "overview", method: "GET", path: "/admin/commerce/overview", implemented: false },
  listOrders: { key: "listOrders", method: "GET", path: "/admin/commerce/orders", implemented: false },
  orderDetail: { key: "orderDetail", method: "GET", path: "/admin/commerce/orders/:id", implemented: false },
  verifyPayment: { key: "verifyPayment", method: "POST", path: "/admin/commerce/orders/:id/payment/verify", implemented: false },
  approveOrder: { key: "approveOrder", method: "POST", path: "/admin/commerce/orders/:id/approve", implemented: false },
  rejectOrder: { key: "rejectOrder", method: "POST", path: "/admin/commerce/orders/:id/reject", implemented: false },
  fulfill: { key: "fulfill", method: "POST", path: "/admin/commerce/orders/:id/fulfill", implemented: false },
  listSubscriptions: { key: "listSubscriptions", method: "GET", path: "/admin/commerce/subscriptions", implemented: false },
  listEntitlements: { key: "listEntitlements", method: "GET", path: "/admin/commerce/entitlements", implemented: false },
  audit: { key: "audit", method: "GET", path: "/admin/commerce/audit", implemented: false },
  resendNotification: { key: "resendNotification", method: "POST", path: "/admin/commerce/notifications/:id/resend", implemented: false },
  searchCustomers: { key: "searchCustomers", method: "GET", path: "/admin/users", implemented: true },
  customerDetail: { key: "customerDetail", method: "GET", path: "/admin/commerce/customers/:id", implemented: false },
  activateSubscription: { key: "activateSubscription", method: "POST", path: "rpc:admin_assign_paid_plan", implemented: true },
  adjustSubscription: { key: "adjustSubscription", method: "POST", path: "/admin/commerce/customers/:id/subscription/:action", implemented: false },
  grantCourse: { key: "grantCourse", method: "POST", path: "/admin/commerce/customers/:id/entitlements", implemented: false },
  revokeCourse: { key: "revokeCourse", method: "POST", path: "/admin/commerce/entitlements/:id/revoke", implemented: false },
  listInvitations: { key: "listInvitations", method: "GET", path: "/admin/commerce/invitations", implemented: false },
  sendInvitation: { key: "sendInvitation", method: "POST", path: "/admin/commerce/invitations", implemented: false },
  resendInvitation: { key: "resendInvitation", method: "POST", path: "/admin/commerce/invitations/:id/resend", implemented: false },
  sendEmail: { key: "sendEmail", method: "POST", path: "/admin/commerce/customers/:id/emails", implemented: false },
} as const satisfies Record<string, EndpointContract>;

export type InvitationStatus = "not_sent" | "sent" | "delivered" | "claimed" | "failed" | "expired";
export type GrantReason =
  | "paid_order"
  | "complimentary"
  | "promotion"
  | "support_compensation"
  | "manual_verified_payment"
  | "administrative_correction"
  | "other";
export type SubscriptionAction = "add_quota" | "extend" | "suspend" | "reinstate" | "renew";
export type EmailKind = "payment_confirmation" | "activation" | "course_access" | "account_invitation" | "resend_last";

export interface CustomerSummary {
  id: string;
  name: string | null;
  email: string;
  accountStatus: "active" | "no_account" | "suspended";
  currentPlan: string | null;
  storiesRemaining: number | null;
  storiesLimit: number | null;
  ownedCourses: number;
  lastPaymentStatus: PaymentReviewStatus | null;
  invitationStatus: InvitationStatus;
}

export interface CustomerInvitation {
  id: string;
  email: string;
  relatedOrderReference: string | null;
  servicesWaiting: string[];
  sentAt: string | null;
  status: InvitationStatus;
}


export class CommerceNotConnectedError extends Error {
  readonly endpoint: EndpointContract;
  constructor(endpoint: EndpointContract) {
    super(`Not yet connected: ${endpoint.method} ${endpoint.path}`);
    this.name = "CommerceNotConnectedError";
    this.endpoint = endpoint;
  }
}

async function call<T>(ep: EndpointContract, path: string, init?: RequestInit): Promise<T> {
  if (!ep.implemented) throw new CommerceNotConnectedError(ep);
  return apiClient(path, init) as Promise<T>;
}

/** Idempotency key per order + item set so duplicate clicks cannot double-grant. */
export function fulfillmentIdempotencyKey(orderId: string, itemIds: string[]): string {
  return `fulfill:${orderId}:${[...itemIds].sort().join(",")}`;
}

/**
 * Delivery gate. Requires trusted payment verification, explicit approval,
 * AND backend eligibility. A receipt screenshot alone never qualifies.
 */
export function canDeliver(order: CommerceOrder): boolean {
  return (
    order.payment.status === "verified" &&
    order.approval.status === "approved" &&
    order.eligibility.canFulfill === true
  );
}

export const adminCommerceApi = {
  getOverview: () => call<CommerceOverview>(COMMERCE_ENDPOINTS.overview, COMMERCE_ENDPOINTS.overview.path),
  listOrders: () => call<CommerceOrder[]>(COMMERCE_ENDPOINTS.listOrders, COMMERCE_ENDPOINTS.listOrders.path),
  verifyPayment: (id: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.verifyPayment, `/admin/commerce/orders/${id}/payment/verify`, { method: "POST" }),
  approveOrder: (id: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.approveOrder, `/admin/commerce/orders/${id}/approve`, { method: "POST" }),
  rejectOrder: (id: string, reason: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.rejectOrder, `/admin/commerce/orders/${id}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
  fulfill: (id: string, itemIds: string[]) =>
    call<FulfillmentResult>(COMMERCE_ENDPOINTS.fulfill, `/admin/commerce/orders/${id}/fulfill`, {
      method: "POST",
      headers: { "Idempotency-Key": fulfillmentIdempotencyKey(id, itemIds) },
      body: JSON.stringify({ itemIds }),
    }),
  listSubscriptions: () =>
    call<SubscriptionRecord[]>(COMMERCE_ENDPOINTS.listSubscriptions, COMMERCE_ENDPOINTS.listSubscriptions.path),
  listEntitlements: () =>
    call<CourseEntitlement[]>(COMMERCE_ENDPOINTS.listEntitlements, COMMERCE_ENDPOINTS.listEntitlements.path),
  listAudit: () => call<CommerceAuditEvent[]>(COMMERCE_ENDPOINTS.audit, COMMERCE_ENDPOINTS.audit.path),
};

export type PaidTier = "parent" | "growth" | "pro";
export const PAID_TIERS: readonly PaidTier[] = ["parent", "growth", "pro"];
export const isPaidTier = (t: string | null | undefined): t is PaidTier =>
  !!t && (PAID_TIERS as readonly string[]).includes(t);

interface RawAdminUser { id?: unknown; email?: string | null; name?: string | null }
function extractUsers(raw: unknown): RawAdminUser[] {
  if (Array.isArray(raw)) return raw as RawAdminUser[];
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const k of ["users", "data", "items"]) if (Array.isArray(o[k])) return o[k] as RawAdminUser[];
  }
  return [];
}

export type PaidTier = "parent" | "growth" | "pro";
export const PAID_TIERS: readonly PaidTier[] = ["parent", "growth", "pro"];
export const isPaidTier = (t: string | null | undefined): t is PaidTier =>
  !!t && (PAID_TIERS as readonly string[]).includes(t);

interface RawAdminUser { id?: unknown; email?: string | null; name?: string | null }
function extractUsers(raw: unknown): RawAdminUser[] {
  if (Array.isArray(raw)) return raw as RawAdminUser[];
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const k of ["users", "data", "items"]) if (Array.isArray(o[k])) return o[k] as RawAdminUser[];
  }
  return [];
}

/** Service-distribution actions. searchCustomers + activateSubscription are connected; the rest throw without network. */
export const adminDistributionApi = {
  /** Real lookup: GET /admin/users (Backend Core), filtered client-side by email or name. */
  searchCustomers: async (q: string): Promise<CustomerSummary[]> => {
    const list = extractUsers(await apiClient("/admin/users"));
    const needle = q.trim().toLowerCase();
    return list
      .filter((u) => typeof u.id === "string" && typeof u.email === "string")
      .filter((u) => !needle || u.email!.toLowerCase().includes(needle) || (u.name ?? "").toLowerCase().includes(needle))
      .map((u) => ({
        id: u.id as string,
        name: u.name ?? null,
        email: u.email as string,
        accountStatus: "active" as const,
        currentPlan: null,
        storiesRemaining: null,
        storiesLimit: null,
        ownedCourses: 0,
        lastPaymentStatus: null,
        invitationStatus: "not_sent" as const,
      }));
  },
  customerDetail: { key: "customerDetail", method: "GET", path: "/admin/commerce/customers/:id", implemented: false },
  activateSubscription: { key: "activateSubscription", method: "POST", path: "rpc:admin_assign_paid_plan", implemented: true },
  adjustSubscription: { key: "adjustSubscription", method: "POST", path: "/admin/commerce/customers/:id/subscription/:action", implemented: false },
  grantCourse: { key: "grantCourse", method: "POST", path: "/admin/commerce/customers/:id/entitlements", implemented: false },
  revokeCourse: { key: "revokeCourse", method: "POST", path: "/admin/commerce/entitlements/:id/revoke", implemented: false },
  listInvitations: { key: "listInvitations", method: "GET", path: "/admin/commerce/invitations", implemented: false },
  sendInvitation: { key: "sendInvitation", method: "POST", path: "/admin/commerce/invitations", implemented: false },
  resendInvitation: { key: "resendInvitation", method: "POST", path: "/admin/commerce/invitations/:id/resend", implemented: false },
  sendEmail: { key: "sendEmail", method: "POST", path: "/admin/commerce/customers/:id/emails", implemented: false },
} as const satisfies Record<string, EndpointContract>;

export type InvitationStatus = "not_sent" | "sent" | "delivered" | "claimed" | "failed" | "expired";
export type GrantReason =
  | "paid_order"
  | "complimentary"
  | "promotion"
  | "support_compensation"
  | "manual_verified_payment"
  | "administrative_correction"
  | "other";
export type SubscriptionAction = "add_quota" | "extend" | "suspend" | "reinstate" | "renew";
export type EmailKind = "payment_confirmation" | "activation" | "course_access" | "account_invitation" | "resend_last";

export interface CustomerSummary {
  id: string;
  name: string | null;
  email: string;
  accountStatus: "active" | "no_account" | "suspended";
  currentPlan: string | null;
  storiesRemaining: number | null;
  storiesLimit: number | null;
  ownedCourses: number;
  lastPaymentStatus: PaymentReviewStatus | null;
  invitationStatus: InvitationStatus;
}

export interface CustomerInvitation {
  id: string;
  email: string;
  relatedOrderReference: string | null;
  servicesWaiting: string[];
  sentAt: string | null;
  status: InvitationStatus;
}


export class CommerceNotConnectedError extends Error {
  readonly endpoint: EndpointContract;
  constructor(endpoint: EndpointContract) {
    super(`Not yet connected: ${endpoint.method} ${endpoint.path}`);
    this.name = "CommerceNotConnectedError";
    this.endpoint = endpoint;
  }
}

async function call<T>(ep: EndpointContract, path: string, init?: RequestInit): Promise<T> {
  if (!ep.implemented) throw new CommerceNotConnectedError(ep);
  return apiClient(path, init) as Promise<T>;
}

/** Idempotency key per order + item set so duplicate clicks cannot double-grant. */
export function fulfillmentIdempotencyKey(orderId: string, itemIds: string[]): string {
  return `fulfill:${orderId}:${[...itemIds].sort().join(",")}`;
}

/**
 * Delivery gate. Requires trusted payment verification, explicit approval,
 * AND backend eligibility. A receipt screenshot alone never qualifies.
 */
export function canDeliver(order: CommerceOrder): boolean {
  return (
    order.payment.status === "verified" &&
    order.approval.status === "approved" &&
    order.eligibility.canFulfill === true
  );
}

export const adminCommerceApi = {
  getOverview: () => call<CommerceOverview>(COMMERCE_ENDPOINTS.overview, COMMERCE_ENDPOINTS.overview.path),
  listOrders: () => call<CommerceOrder[]>(COMMERCE_ENDPOINTS.listOrders, COMMERCE_ENDPOINTS.listOrders.path),
  verifyPayment: (id: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.verifyPayment, `/admin/commerce/orders/${id}/payment/verify`, { method: "POST" }),
  approveOrder: (id: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.approveOrder, `/admin/commerce/orders/${id}/approve`, { method: "POST" }),
  rejectOrder: (id: string, reason: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.rejectOrder, `/admin/commerce/orders/${id}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
  fulfill: (id: string, itemIds: string[]) =>
    call<FulfillmentResult>(COMMERCE_ENDPOINTS.fulfill, `/admin/commerce/orders/${id}/fulfill`, {
      method: "POST",
      headers: { "Idempotency-Key": fulfillmentIdempotencyKey(id, itemIds) },
      body: JSON.stringify({ itemIds }),
    }),
  listSubscriptions: () =>
    call<SubscriptionRecord[]>(COMMERCE_ENDPOINTS.listSubscriptions, COMMERCE_ENDPOINTS.listSubscriptions.path),
  listEntitlements: () =>
    call<CourseEntitlement[]>(COMMERCE_ENDPOINTS.listEntitlements, COMMERCE_ENDPOINTS.listEntitlements.path),
  listAudit: () => call<CommerceAuditEvent[]>(COMMERCE_ENDPOINTS.audit, COMMERCE_ENDPOINTS.audit.path),
};

export type PaidTier = "parent" | "growth" | "pro";
export const PAID_TIERS: readonly PaidTier[] = ["parent", "growth", "pro"];
export const isPaidTier = (t: string | null | undefined): t is PaidTier =>
  !!t && (PAID_TIERS as readonly string[]).includes(t);

interface RawAdminUser { id?: unknown; email?: string | null; name?: string | null }
function extractUsers(raw: unknown): RawAdminUser[] {
  if (Array.isArray(raw)) return raw as RawAdminUser[];
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const k of ["users", "data", "items"]) if (Array.isArray(o[k])) return o[k] as RawAdminUser[];
  }
  return [];
}

/** Service-distribution actions. searchCustomers + activateSubscription are connected; the rest throw without network. */
export const adminDistributionApi = {
  /** Real lookup: GET /admin/users (Backend Core), filtered client-side by email or name. */
  searchCustomers: async (q: string): Promise<CustomerSummary[]> => {
    const list = extractUsers(await apiClient("/admin/users"));
    const needle = q.trim().toLowerCase();
    return list
      .filter((u) => typeof u.id === "string" && typeof u.email === "string")
      .filter((u) => !needle || u.email!.toLowerCase().includes(needle) || (u.name ?? "").toLowerCase().includes(needle))
      .map((u) => ({
        id: u.id as string,
        name: u.name ?? null,
        email: u.email as string,
        accountStatus: "active" as const,
        currentPlan: null,
        storiesRemaining: null,
        storiesLimit: null,
        ownedCourses: 0,
        lastPaymentStatus: null,
        invitationStatus: "not_sent" as const,
      }));
  },
  customerDetail: (id: string) =>
    call<CustomerSummary>(COMMERCE_ENDPOINTS.customerDetail, `/admin/commerce/customers/${id}`),
  /**
   * Manual paid-plan assignment. DB RPC `admin_assign_paid_plan` is the authority
   * (admin/super_admin only; rejects Paddle-managed users). Errors surface verbatim.
   */
  activateSubscription: async (userId: string, tier: string): Promise<unknown> => {
    if (!isPaidTier(tier)) throw new Error(`Invalid plan for manual assignment: ${tier}. Only parent, growth or pro.`);
    if (!userId) throw new Error("Missing customer user id");
    const { data, error } = await supabase.rpc("admin_assign_paid_plan" as never, { _user_id: userId, _plan_tier: tier } as never);
    if (error) throw new Error(error.message || "Activation failed");
    return data;
  },
  adjustSubscription: { key: "adjustSubscription", method: "POST", path: "/admin/commerce/customers/:id/subscription/:action", implemented: false },
  grantCourse: { key: "grantCourse", method: "POST", path: "/admin/commerce/customers/:id/entitlements", implemented: false },
  revokeCourse: { key: "revokeCourse", method: "POST", path: "/admin/commerce/entitlements/:id/revoke", implemented: false },
  listInvitations: { key: "listInvitations", method: "GET", path: "/admin/commerce/invitations", implemented: false },
  sendInvitation: { key: "sendInvitation", method: "POST", path: "/admin/commerce/invitations", implemented: false },
  resendInvitation: { key: "resendInvitation", method: "POST", path: "/admin/commerce/invitations/:id/resend", implemented: false },
  sendEmail: { key: "sendEmail", method: "POST", path: "/admin/commerce/customers/:id/emails", implemented: false },
} as const satisfies Record<string, EndpointContract>;

export type InvitationStatus = "not_sent" | "sent" | "delivered" | "claimed" | "failed" | "expired";
export type GrantReason =
  | "paid_order"
  | "complimentary"
  | "promotion"
  | "support_compensation"
  | "manual_verified_payment"
  | "administrative_correction"
  | "other";
export type SubscriptionAction = "add_quota" | "extend" | "suspend" | "reinstate" | "renew";
export type EmailKind = "payment_confirmation" | "activation" | "course_access" | "account_invitation" | "resend_last";

export interface CustomerSummary {
  id: string;
  name: string | null;
  email: string;
  accountStatus: "active" | "no_account" | "suspended";
  currentPlan: string | null;
  storiesRemaining: number | null;
  storiesLimit: number | null;
  ownedCourses: number;
  lastPaymentStatus: PaymentReviewStatus | null;
  invitationStatus: InvitationStatus;
}

export interface CustomerInvitation {
  id: string;
  email: string;
  relatedOrderReference: string | null;
  servicesWaiting: string[];
  sentAt: string | null;
  status: InvitationStatus;
}


export class CommerceNotConnectedError extends Error {
  readonly endpoint: EndpointContract;
  constructor(endpoint: EndpointContract) {
    super(`Not yet connected: ${endpoint.method} ${endpoint.path}`);
    this.name = "CommerceNotConnectedError";
    this.endpoint = endpoint;
  }
}

async function call<T>(ep: EndpointContract, path: string, init?: RequestInit): Promise<T> {
  if (!ep.implemented) throw new CommerceNotConnectedError(ep);
  return apiClient(path, init) as Promise<T>;
}

/** Idempotency key per order + item set so duplicate clicks cannot double-grant. */
export function fulfillmentIdempotencyKey(orderId: string, itemIds: string[]): string {
  return `fulfill:${orderId}:${[...itemIds].sort().join(",")}`;
}

/**
 * Delivery gate. Requires trusted payment verification, explicit approval,
 * AND backend eligibility. A receipt screenshot alone never qualifies.
 */
export function canDeliver(order: CommerceOrder): boolean {
  return (
    order.payment.status === "verified" &&
    order.approval.status === "approved" &&
    order.eligibility.canFulfill === true
  );
}

export const adminCommerceApi = {
  getOverview: () => call<CommerceOverview>(COMMERCE_ENDPOINTS.overview, COMMERCE_ENDPOINTS.overview.path),
  listOrders: () => call<CommerceOrder[]>(COMMERCE_ENDPOINTS.listOrders, COMMERCE_ENDPOINTS.listOrders.path),
  verifyPayment: (id: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.verifyPayment, `/admin/commerce/orders/${id}/payment/verify`, { method: "POST" }),
  approveOrder: (id: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.approveOrder, `/admin/commerce/orders/${id}/approve`, { method: "POST" }),
  rejectOrder: (id: string, reason: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.rejectOrder, `/admin/commerce/orders/${id}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
  fulfill: (id: string, itemIds: string[]) =>
    call<FulfillmentResult>(COMMERCE_ENDPOINTS.fulfill, `/admin/commerce/orders/${id}/fulfill`, {
      method: "POST",
      headers: { "Idempotency-Key": fulfillmentIdempotencyKey(id, itemIds) },
      body: JSON.stringify({ itemIds }),
    }),
  listSubscriptions: () =>
    call<SubscriptionRecord[]>(COMMERCE_ENDPOINTS.listSubscriptions, COMMERCE_ENDPOINTS.listSubscriptions.path),
  listEntitlements: () =>
    call<CourseEntitlement[]>(COMMERCE_ENDPOINTS.listEntitlements, COMMERCE_ENDPOINTS.listEntitlements.path),
  listAudit: () => call<CommerceAuditEvent[]>(COMMERCE_ENDPOINTS.audit, COMMERCE_ENDPOINTS.audit.path),
};

export type PaidTier = "parent" | "growth" | "pro";
export const PAID_TIERS: readonly PaidTier[] = ["parent", "growth", "pro"];
export const isPaidTier = (t: string | null | undefined): t is PaidTier =>
  !!t && (PAID_TIERS as readonly string[]).includes(t);

interface RawAdminUser { id?: unknown; email?: string | null; name?: string | null }
function extractUsers(raw: unknown): RawAdminUser[] {
  if (Array.isArray(raw)) return raw as RawAdminUser[];
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const k of ["users", "data", "items"]) if (Array.isArray(o[k])) return o[k] as RawAdminUser[];
  }
  return [];
}

/** Service-distribution actions. searchCustomers + activateSubscription are connected; the rest throw without network. */
export const adminDistributionApi = {
  /** Real lookup: GET /admin/users (Backend Core), filtered client-side by email or name. */
  searchCustomers: async (q: string): Promise<CustomerSummary[]> => {
    const list = extractUsers(await apiClient("/admin/users"));
    const needle = q.trim().toLowerCase();
    return list
      .filter((u) => typeof u.id === "string" && typeof u.email === "string")
      .filter((u) => !needle || u.email!.toLowerCase().includes(needle) || (u.name ?? "").toLowerCase().includes(needle))
      .map((u) => ({
        id: u.id as string,
        name: u.name ?? null,
        email: u.email as string,
        accountStatus: "active" as const,
        currentPlan: null,
        storiesRemaining: null,
        storiesLimit: null,
        ownedCourses: 0,
        lastPaymentStatus: null,
        invitationStatus: "not_sent" as const,
      }));
  },
  customerDetail: { key: "customerDetail", method: "GET", path: "/admin/commerce/customers/:id", implemented: false },
  activateSubscription: { key: "activateSubscription", method: "POST", path: "rpc:admin_assign_paid_plan", implemented: true },
  adjustSubscription: { key: "adjustSubscription", method: "POST", path: "/admin/commerce/customers/:id/subscription/:action", implemented: false },
  grantCourse: { key: "grantCourse", method: "POST", path: "/admin/commerce/customers/:id/entitlements", implemented: false },
  revokeCourse: { key: "revokeCourse", method: "POST", path: "/admin/commerce/entitlements/:id/revoke", implemented: false },
  listInvitations: { key: "listInvitations", method: "GET", path: "/admin/commerce/invitations", implemented: false },
  sendInvitation: { key: "sendInvitation", method: "POST", path: "/admin/commerce/invitations", implemented: false },
  resendInvitation: { key: "resendInvitation", method: "POST", path: "/admin/commerce/invitations/:id/resend", implemented: false },
  sendEmail: { key: "sendEmail", method: "POST", path: "/admin/commerce/customers/:id/emails", implemented: false },
} as const satisfies Record<string, EndpointContract>;

export type InvitationStatus = "not_sent" | "sent" | "delivered" | "claimed" | "failed" | "expired";
export type GrantReason =
  | "paid_order"
  | "complimentary"
  | "promotion"
  | "support_compensation"
  | "manual_verified_payment"
  | "administrative_correction"
  | "other";
export type SubscriptionAction = "add_quota" | "extend" | "suspend" | "reinstate" | "renew";
export type EmailKind = "payment_confirmation" | "activation" | "course_access" | "account_invitation" | "resend_last";

export interface CustomerSummary {
  id: string;
  name: string | null;
  email: string;
  accountStatus: "active" | "no_account" | "suspended";
  currentPlan: string | null;
  storiesRemaining: number | null;
  storiesLimit: number | null;
  ownedCourses: number;
  lastPaymentStatus: PaymentReviewStatus | null;
  invitationStatus: InvitationStatus;
}

export interface CustomerInvitation {
  id: string;
  email: string;
  relatedOrderReference: string | null;
  servicesWaiting: string[];
  sentAt: string | null;
  status: InvitationStatus;
}


export class CommerceNotConnectedError extends Error {
  readonly endpoint: EndpointContract;
  constructor(endpoint: EndpointContract) {
    super(`Not yet connected: ${endpoint.method} ${endpoint.path}`);
    this.name = "CommerceNotConnectedError";
    this.endpoint = endpoint;
  }
}

async function call<T>(ep: EndpointContract, path: string, init?: RequestInit): Promise<T> {
  if (!ep.implemented) throw new CommerceNotConnectedError(ep);
  return apiClient(path, init) as Promise<T>;
}

/** Idempotency key per order + item set so duplicate clicks cannot double-grant. */
export function fulfillmentIdempotencyKey(orderId: string, itemIds: string[]): string {
  return `fulfill:${orderId}:${[...itemIds].sort().join(",")}`;
}

/**
 * Delivery gate. Requires trusted payment verification, explicit approval,
 * AND backend eligibility. A receipt screenshot alone never qualifies.
 */
export function canDeliver(order: CommerceOrder): boolean {
  return (
    order.payment.status === "verified" &&
    order.approval.status === "approved" &&
    order.eligibility.canFulfill === true
  );
}

export const adminCommerceApi = {
  getOverview: () => call<CommerceOverview>(COMMERCE_ENDPOINTS.overview, COMMERCE_ENDPOINTS.overview.path),
  listOrders: () => call<CommerceOrder[]>(COMMERCE_ENDPOINTS.listOrders, COMMERCE_ENDPOINTS.listOrders.path),
  verifyPayment: (id: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.verifyPayment, `/admin/commerce/orders/${id}/payment/verify`, { method: "POST" }),
  approveOrder: (id: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.approveOrder, `/admin/commerce/orders/${id}/approve`, { method: "POST" }),
  rejectOrder: (id: string, reason: string) =>
    call<CommerceOrder>(COMMERCE_ENDPOINTS.rejectOrder, `/admin/commerce/orders/${id}/reject`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),
  fulfill: (id: string, itemIds: string[]) =>
    call<FulfillmentResult>(COMMERCE_ENDPOINTS.fulfill, `/admin/commerce/orders/${id}/fulfill`, {
      method: "POST",
      headers: { "Idempotency-Key": fulfillmentIdempotencyKey(id, itemIds) },
      body: JSON.stringify({ itemIds }),
    }),
  listSubscriptions: () =>
    call<SubscriptionRecord[]>(COMMERCE_ENDPOINTS.listSubscriptions, COMMERCE_ENDPOINTS.listSubscriptions.path),
  listEntitlements: () =>
    call<CourseEntitlement[]>(COMMERCE_ENDPOINTS.listEntitlements, COMMERCE_ENDPOINTS.listEntitlements.path),
  listAudit: () => call<CommerceAuditEvent[]>(COMMERCE_ENDPOINTS.audit, COMMERCE_ENDPOINTS.audit.path),
};

export type PaidTier = "parent" | "growth" | "pro";
export const PAID_TIERS: readonly PaidTier[] = ["parent", "growth", "pro"];
export const isPaidTier = (t: string | null | undefined): t is PaidTier =>
  !!t && (PAID_TIERS as readonly string[]).includes(t);

interface RawAdminUser { id?: unknown; email?: string | null; name?: string | null }
function extractUsers(raw: unknown): RawAdminUser[] {
  if (Array.isArray(raw)) return raw as RawAdminUser[];
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const k of ["users", "data", "items"]) if (Array.isArray(o[k])) return o[k] as RawAdminUser[];
  }
  return [];
}

/** Service-distribution actions. searchCustomers + activateSubscription are connected; the rest throw without network. */
export const adminDistributionApi = {
  searchCustomers: (q: string) =>
    call<CustomerSummary[]>(COMMERCE_ENDPOINTS.searchCustomers, `/admin/commerce/customers?q=${encodeURIComponent(q)}`),
  customerDetail: (id: string) =>
    call<CustomerSummary>(COMMERCE_ENDPOINTS.customerDetail, `/admin/commerce/customers/${id}`),
  /**
   * Manual paid-plan assignment. DB RPC `admin_assign_paid_plan` is the authority
   * (admin/super_admin only; rejects Paddle-managed users). Errors surface verbatim.
   */
  activateSubscription: async (userId: string, tier: string): Promise<unknown> => {
    if (!isPaidTier(tier)) throw new Error(`Invalid plan for manual assignment: ${tier}. Only parent, growth or pro.`);
    if (!userId) throw new Error("Missing customer user id");
    const { data, error } = await supabase.rpc("admin_assign_paid_plan" as never, { _user_id: userId, _plan_tier: tier } as never);
    if (error) throw new Error(error.message || "Activation failed");
    return data;
  },
  adjustSubscription: (customerEmail: string, action: SubscriptionAction, note?: string) =>
    call<unknown>(COMMERCE_ENDPOINTS.adjustSubscription, `/admin/commerce/customers/${encodeURIComponent(customerEmail)}/subscription/${action}`, {
      method: "POST",
      body: JSON.stringify({ note }),
    }),
  grantCourse: (customerEmail: string, productId: string, reason: GrantReason, note?: string, orderReference?: string) =>
    call<unknown>(COMMERCE_ENDPOINTS.grantCourse, `/admin/commerce/customers/${encodeURIComponent(customerEmail)}/entitlements`, {
      method: "POST",
      body: JSON.stringify({ productId, reason, note, orderReference }),
    }),
  revokeCourse: (entitlementId: string) =>
    call<unknown>(COMMERCE_ENDPOINTS.revokeCourse, `/admin/commerce/entitlements/${entitlementId}/revoke`, { method: "POST" }),
  listInvitations: () => call<CustomerInvitation[]>(COMMERCE_ENDPOINTS.listInvitations, COMMERCE_ENDPOINTS.listInvitations.path),
  sendInvitation: (email: string) =>
    call<unknown>(COMMERCE_ENDPOINTS.sendInvitation, COMMERCE_ENDPOINTS.sendInvitation.path, {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  resendInvitation: (id: string) =>
    call<unknown>(COMMERCE_ENDPOINTS.resendInvitation, `/admin/commerce/invitations/${id}/resend`, { method: "POST" }),
  sendEmail: (customerEmail: string, kind: EmailKind) =>
    call<unknown>(COMMERCE_ENDPOINTS.sendEmail, `/admin/commerce/customers/${encodeURIComponent(customerEmail)}/emails`, {
      method: "POST",
      body: JSON.stringify({ kind }),
    }),
};
