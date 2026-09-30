/**
 * Payment Methods & Settings — frontend contract for Backend Core.
 *
 * Every endpoint is `implemented: false`: calls throw CommerceNotConnectedError
 * without touching the network. No gateway secrets are ever held here; the
 * frontend only handles safe display metadata and backend-reported status.
 */
import { apiClient } from "./client";
import { CommerceNotConnectedError, type EndpointContract } from "@/api/adminCommerce.api";

export type MethodKind = "manual" | "gateway";
export type MethodType = "wire_swift" | "ach" | "domestic_bank" | "manual_reference" | "paymob" | "paddle" | "future_gateway";
export type PayCurrency = "USD" | "EUR" | "EGP" | "GBP";

/** Backend-reported status. "unknown" = backend has not reported anything. */
export type ConnectionStatus = "unknown" | "connected" | "error" | "not_configured";

export interface BankAccountConfig {
  id: string;
  displayName: string;
  beneficiaryName: string;
  bankName: string;
  bankCountry: string;
  accountOrIban: string;
  routingAba?: string;
  swiftBic?: string;
  currencies: PayCurrency[];
  countries: string[];
  instructions: string;
  processingTime: string;
  referenceRequired: boolean;
  proofRequired: boolean;
  enabled: boolean;
}

export interface PaymentMethodConfig {
  id: string;
  type: MethodType;
  kind: MethodKind;
  name: string;
  enabled: boolean;
  mode?: "test" | "live";
  currencies: PayCurrency[];
  countries: string[];
  instructions: string;
  /** Backend-reported only. */
  connection: ConnectionStatus;
  lastCheckAt: string | null;
  webhook?: ConnectionStatus;
  accounts?: BankAccountConfig[];
  /** Whether a verified Test Connection endpoint exists for this gateway. */
  testEndpointAvailable: boolean;
  gatewayFeatures?: { label: string; available: boolean | null }[];
}

export const PAYMENT_SETTINGS_ENDPOINTS = {
  list: { key: "listPaymentMethods", method: "GET", path: "/admin/commerce/payment-methods", implemented: false },
  update: { key: "updatePaymentMethod", method: "PATCH", path: "/admin/commerce/payment-methods/:id", implemented: false },
  toggle: { key: "togglePaymentMethod", method: "POST", path: "/admin/commerce/payment-methods/:id/:enable|disable", implemented: false },
  reorder: { key: "reorderPaymentMethods", method: "PATCH", path: "/admin/commerce/payment-methods/order", implemented: false },
  testConnection: { key: "testGateway", method: "POST", path: "/admin/commerce/payment-methods/:id/test", implemented: false },
  checkoutMethods: { key: "checkoutMethods", method: "GET", path: "/commerce/checkout/payment-methods?amount=&currency=&country=&productType=", implemented: false },
  paymentStats: { key: "paymentStats", method: "GET", path: "/admin/commerce/payments/stats", implemented: false },
} satisfies Record<string, EndpointContract>;

async function call<T>(ep: EndpointContract, path: string, init?: RequestInit): Promise<T> {
  if (!ep.implemented) throw new CommerceNotConnectedError(ep);
  return apiClient(path, init) as Promise<T>;
}

const E = PAYMENT_SETTINGS_ENDPOINTS;
export const paymentSettingsApi = {
  list: () => call<PaymentMethodConfig[]>(E.list, E.list.path),
  update: (cfg: PaymentMethodConfig) =>
    call<PaymentMethodConfig>(E.update, `/admin/commerce/payment-methods/${cfg.id}`, { method: "PATCH", body: JSON.stringify(cfg) }),
  toggle: (id: string, enable: boolean) =>
    call<void>(E.toggle, `/admin/commerce/payment-methods/${id}/${enable ? "enable" : "disable"}`, { method: "POST" }),
  reorder: (ids: string[]) => call<void>(E.reorder, E.reorder.path, { method: "PATCH", body: JSON.stringify({ ids }) }),
  testConnection: (id: string) => call<{ ok: boolean }>(E.testConnection, `/admin/commerce/payment-methods/${id}/test`, { method: "POST" }),
};

/** Fields relevant per transfer type (only these are shown in the form). */
export function bankFieldsFor(type: MethodType): { routing: boolean; swift: boolean } {
  return { routing: type === "ach", swift: type === "wire_swift" };
}

/** Accounts a customer may see for a given currency/country (enabled only). */
export function accountsForCheckout(m: PaymentMethodConfig, currency: PayCurrency, country: string): BankAccountConfig[] {
  return (m.accounts ?? []).filter(
    (a) => a.enabled && a.currencies.includes(currency) && (a.countries.length === 0 || a.countries.includes(country)),
  );
}

/** Layout templates only — every value shown to admins is marked "not from backend". */
export const METHOD_TEMPLATES: PaymentMethodConfig[] = [
  { id: "wire_swift", type: "wire_swift", kind: "manual", name: "International Wire / SWIFT", enabled: false, currencies: ["USD", "EUR"], countries: [], instructions: "", connection: "unknown", lastCheckAt: null, accounts: [], testEndpointAvailable: false },
  { id: "ach", type: "ach", kind: "manual", name: "ACH Bank Transfer (manual)", enabled: false, currencies: ["USD"], countries: ["US"], instructions: "", connection: "unknown", lastCheckAt: null, accounts: [], testEndpointAvailable: false },
  { id: "domestic_bank", type: "domestic_bank", kind: "manual", name: "Domestic Bank Transfer", enabled: false, currencies: ["EGP"], countries: ["EG"], instructions: "", connection: "unknown", lastCheckAt: null, accounts: [], testEndpointAvailable: false },
  { id: "manual_reference", type: "manual_reference", kind: "manual", name: "Manual Payment Reference", enabled: false, currencies: ["EGP", "USD"], countries: [], instructions: "", connection: "unknown", lastCheckAt: null, accounts: [], testEndpointAvailable: false },
  { id: "paymob", type: "paymob", kind: "gateway", name: "Paymob", enabled: false, mode: "test", currencies: ["EGP"], countries: ["EG"], instructions: "", connection: "unknown", lastCheckAt: null, webhook: "unknown", testEndpointAvailable: false,
    gatewayFeatures: [{ label: "Hosted checkout", available: null }, { label: "Payment links", available: null }, { label: "Reference payments", available: null }] },
  { id: "paddle", type: "paddle", kind: "gateway", name: "Paddle", enabled: false, mode: "test", currencies: ["USD"], countries: [], instructions: "", connection: "unknown", lastCheckAt: null, webhook: "unknown", testEndpointAvailable: false,
    gatewayFeatures: [{ label: "Checkout", available: null }, { label: "Invoice bank transfer (invoice flow only)", available: null }] },
  { id: "future_gateway", type: "future_gateway", kind: "gateway", name: "Future gateway (not supported yet)", enabled: false, currencies: [], countries: [], instructions: "", connection: "not_configured", lastCheckAt: null, testEndpointAvailable: false },
];
