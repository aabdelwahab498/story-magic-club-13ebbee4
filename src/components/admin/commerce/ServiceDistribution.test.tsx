/**
 * MOCKED frontend tests for the Service Distribution Center.
 * Plans/products and Backend Core responses are mocked; these do NOT prove
 * backend behavior or live E2E.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const USER_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const apiClientMock = vi.fn();
const rpcMock = vi.fn();
vi.mock("@/api/client", () => ({ apiClient: (...a: unknown[]) => apiClientMock(...a) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...a: unknown[]) => rpcMock(...a) } }));
vi.mock("@/lib/plansApi", () => ({
  usePlans: () => ({
    isLoading: false,
    error: null,
    data: [
      { id: "p-free", slug: "free", name: { en: "Free" }, description: {}, price_usd: 0, price_egp: 0, is_featured: false, features: ["STORY_GENERATION"], limits: { STORIES_PER_MONTH: 1 } },
      { id: "p-parent", slug: "parent", name: { en: "Parent" }, description: {}, price_usd: 9, price_egp: 0, is_featured: false, features: ["STORY_GENERATION", "PDF_EXPORT"], limits: { STORIES_PER_MONTH: 30 } },
    ],
  }),
}));
vi.mock("@/lib/contentApi", () => ({
  useProducts: () => ({
    isLoading: false,
    error: null,
    data: [{ id: "c1", sku: "C-1", name: { en: "Storytelling Course — Part 1" }, description: {}, category: "course", image: null, gallery: null, price_egp: 0, price_usd: 19, price_eur: 0, age_range: null, stock: null, active: true, featured: false }],
  }),
}));

import { toast } from "sonner";
import {
  ActivateSubscriptionWizard,
  GiveCourseWizard,
  InvitationDialog,
  QuickActions,
  BACKEND_REQUIRED_MSG,
} from "./ServiceDistribution";
import { adminDistributionApi } from "@/api/adminCommerce.api";
import AdminCommerceHubPage from "@/pages/admin/AdminCommerceHubPage";

const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
const click = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const findCustomer = async () => {
  fireEvent.change(screen.getByLabelText(/customer email/i), { target: { value: "ahmed@example.com" } });
  click(/^find$/i);
  await screen.findByTestId("chosen-customer");
};

beforeEach(() => {
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
  apiClientMock.mockReset();
  apiClientMock.mockResolvedValue([
    { id: USER_ID, email: "ahmed@example.com", name: "Ahmed", roles: ["user"] },
    { id: "other", email: "sara@example.com", name: "Sara", roles: [] },
  ]);
  rpcMock.mockReset();
  rpcMock.mockResolvedValue({ data: { applied: true }, error: null });
});

describe("quick actions", () => {
  it("shows all quick action buttons", () => {
    wrap(<QuickActions onAction={() => {}} />);
    for (const n of [/review payments/i, /activate subscription/i, /give course access/i, /send customer invitation/i, /find customer/i, /delivery problems/i, /give service manually/i])
      expect(screen.getByRole("button", { name: n })).toBeInTheDocument();
  });

  it("hub overview shows quick actions and never numbers when not connected", async () => {
    wrap(<AdminCommerceHubPage />);
    expect(screen.getByRole("heading", { name: /quick actions/i })).toBeInTheDocument();
    expect((await screen.findAllByText(/not yet connected/i)).length).toBeGreaterThan(5);
  });
});

describe("activate subscription wizard (manual)", () => {
  const toPayment = async () => {
    wrap(<ActivateSubscriptionWizard open onOpenChange={() => {}} />);
    await findCustomer();
    click(/next/i);
    fireEvent.click(screen.getByRole("radio", { name: /parent/i }));
    click(/next/i);
  };

  it("customer search uses the real admin users API and filters by email/name", async () => {
    const res = await adminDistributionApi.searchCustomers("SARA");
    expect(apiClientMock).toHaveBeenCalledWith("/admin/users");
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ id: "other", email: "sara@example.com", accountStatus: "active", currentPlan: null });
  });

  it("free plan is not offered and cannot be assigned", async () => {
    wrap(<ActivateSubscriptionWizard open onOpenChange={() => {}} />);
    await findCustomer();
    click(/next/i);
    expect(screen.queryByRole("radio", { name: /free/i })).toBeNull();
    await expect(adminDistributionApi.activateSubscription(USER_ID, "free")).rejects.toThrow(/invalid plan/i);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("cannot proceed without manual payment confirmation", async () => {
    await toPayment();
    expect(screen.getByRole("button", { name: /next/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /payment was verified manually/i }));
    expect(screen.getByRole("button", { name: /next/i })).toBeEnabled();
  });

  it("calls admin_assign_paid_plan with exact user UUID + tier, then success", async () => {
    await toPayment();
    fireEvent.click(screen.getByRole("checkbox", { name: /payment was verified manually/i }));
    click(/next/i);
    click(/activate subscription/i);
    expect(await screen.findByText(/activate parent plan for ahmed@example.com/i)).toBeInTheDocument();
    expect(screen.getByText(/manual admin assignment: ahmed@example.com .*one month/i)).toBeInTheDocument();
    click(/yes, activate/i);
    await waitFor(() => expect(rpcMock).toHaveBeenCalledWith("admin_assign_paid_plan", { _user_id: USER_ID, _plan_tier: "parent" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it("failed RPC shows the error and never success", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { message: "User has an active Paddle-managed subscription" } });
    await toPayment();
    fireEvent.click(screen.getByRole("checkbox", { name: /payment was verified manually/i }));
    click(/next/i);
    click(/activate subscription/i);
    click(await screen.findByRole("button", { name: /yes, activate/i }).then(() => /yes, activate/i));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/paddle-managed/i)));
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("give course wizard", () => {
  it("complimentary requires a note, then confirm never shows success", async () => {
    wrap(<GiveCourseWizard open onOpenChange={() => {}} />);
    await findCustomer();
    click(/next/i);
    fireEvent.click(screen.getByRole("radio", { name: /storytelling course/i }));
    click(/next/i);
    fireEvent.click(screen.getByRole("radio", { name: /complimentary/i }));
    expect(screen.getByRole("button", { name: /next/i })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/admin note/i), { target: { value: "Gift" } });
    click(/next/i);
    click(/give course access/i);
    click(await screen.findByRole("button", { name: /yes, give access/i }).then(() => /yes, give access/i));
    await waitFor(() => expect(screen.getByTestId("backend-required")).toBeInTheDocument());
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("invitation dialog", () => {
  it("requires confirmation and never reports email delivery", async () => {
    wrap(<InvitationDialog open onOpenChange={() => {}} email="new@example.com" servicesWaiting={["Parent Plan"]} />);
    expect(screen.getAllByText(/secure link/i).length).toBeGreaterThan(0);
    click(/send invitation/i);
    click(await screen.findByRole("button", { name: /yes, send/i }).then(() => /yes, send/i));
    await waitFor(() => expect(screen.getByTestId("backend-required")).toBeInTheDocument());
    expect(toast.success).not.toHaveBeenCalled();
  });
});
