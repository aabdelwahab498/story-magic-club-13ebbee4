/**
 * MOCKED frontend tests for the Commerce & Fulfillment module.
 * The Backend Core API is mocked; these tests do NOT prove backend behavior,
 * backend Jest, or live staging E2E.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { CommerceOrder } from "@/api/adminCommerce.api";

const fulfill = vi.fn();
vi.mock("@/api/adminCommerce.api", async (orig) => {
  const real = await orig<typeof import("@/api/adminCommerce.api")>();
  return {
    ...real,
    adminCommerceApi: { ...real.adminCommerceApi, fulfill: (...a: unknown[]) => fulfill(...a) },
  };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { canDeliver, fulfillmentIdempotencyKey, adminCommerceApi, CommerceNotConnectedError } from "@/api/adminCommerce.api";
import AdminCommerceHubPage, { OrderDetail } from "./AdminCommerceHubPage";
import { toast } from "sonner";

const base = (over: Partial<CommerceOrder> = {}): CommerceOrder => ({
  id: "o1",
  reference: "NJ-1",
  customerEmail: "c@example.com",
  createdAt: "2026-09-01T00:00:00Z",
  total: 28,
  currency: "USD",
  items: [
    { id: "i1", type: "subscription", title: "Parent", unitPrice: 9, currency: "USD", deliveryStatus: "not_started" },
    { id: "i2", type: "course", title: "Course Part 1", unitPrice: 19, currency: "USD", deliveryStatus: "not_started" },
  ],
  payment: { method: "instapay", status: "verified", providerVerified: false, receiptSignedUrl: null },
  approval: { status: "approved" },
  eligibility: { canFulfill: true },
  ...over,
});

const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );

const deliverBtn = () => screen.getByRole("button", { name: /deliver service|retry failed/i });

beforeEach(() => {
  fulfill.mockReset();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
});

describe("delivery gate (mocked)", () => {
  it("pending payment with receipt screenshot blocks delivery", () => {
    const o = base({ payment: { method: "instapay", status: "pending", providerVerified: false, receiptSignedUrl: "https://x/signed" } });
    expect(canDeliver(o)).toBe(false);
    wrap(<OrderDetail order={o} />);
    expect(deliverBtn()).toBeDisabled();
    expect(screen.getByTestId("deliver-blocked")).toHaveTextContent(/receipt upload is not proof/i);
  });

  it("provider-verified but unapproved blocks delivery", () => {
    const o = base({ payment: { method: "paddle", status: "verified", providerVerified: true }, approval: { status: "not_approved" } });
    expect(canDeliver(o)).toBe(false);
    wrap(<OrderDetail order={o} />);
    expect(deliverBtn()).toBeDisabled();
  });

  it("backend ineligibility blocks even when approved", () => {
    expect(canDeliver(base({ eligibility: { canFulfill: false, reason: "Amount mismatch" } }))).toBe(false);
  });

  it("idempotency key is stable regardless of item order", () => {
    expect(fulfillmentIdempotencyKey("o", ["b", "a"])).toBe(fulfillmentIdempotencyKey("o", ["a", "b"]));
  });
});

describe("fulfillment flow (mocked)", () => {
  it("approved mixed order: confirm, partial failure shows retry, only failed item is retried", async () => {
    fulfill.mockResolvedValueOnce({ orderId: "o1", items: [{ itemId: "i1", status: "delivered" }, { itemId: "i2", status: "failed" }] });
    wrap(<OrderDetail order={base()} />);
    fireEvent.click(deliverBtn());
    fireEvent.click(await screen.findByRole("button", { name: /confirm delivery/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(fulfill).toHaveBeenCalledWith("o1", ["i1", "i2"]);
    expect(screen.getByTestId("item-i1")).toHaveTextContent(/delivered/i);
    expect(screen.getByTestId("item-i2")).toHaveTextContent(/failed/i);

    fulfill.mockResolvedValueOnce({ orderId: "o1", items: [{ itemId: "i2", status: "delivered" }] });
    fireEvent.click(screen.getByRole("button", { name: /retry failed/i }));
    fireEvent.click(await screen.findByRole("button", { name: /confirm delivery/i }));
    await waitFor(() => expect(fulfill).toHaveBeenLastCalledWith("o1", ["i2"]));
  });

  it.each([401, 403, 409, 429, 500])("HTTP %s never shows success", async (code) => {
    fulfill.mockRejectedValueOnce(new Error(`HTTP ${code}`));
    wrap(<OrderDetail order={base()} />);
    fireEvent.click(deliverBtn());
    fireEvent.click(await screen.findByRole("button", { name: /confirm delivery/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("item-i1")).toHaveTextContent(/not started/i);
  });
});

describe("not connected state", () => {
  it("real client refuses network and page shows Not yet connected", async () => {
    await expect(adminCommerceApi.listOrders()).rejects.toBeInstanceOf(CommerceNotConnectedError);
    wrap(<AdminCommerceHubPage />);
    expect(await screen.findAllByText(/not yet connected/i)).not.toHaveLength(0);
  });
});
