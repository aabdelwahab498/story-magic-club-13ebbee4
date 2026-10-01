import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const FULL_ID = "11111111-2222-3333-4444-555555555555";
const row = {
  id: "sub-1", user_id: FULL_ID, plan_tier: "pro", status: "active",
  starts_at: "2026-01-01", expires_at: null, payment_method: "manual",
  created_at: "2026-01-01", cancel_at_period_end: false,
};
let liveRow: Record<string, unknown> | null = { ...row };
const rpc = vi.fn().mockResolvedValue({ data: { applied: true }, error: null });

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => {
  const builder = () => {
    const b: Record<string, unknown> = {};
    b.select = () => b; b.order = () => b; b.eq = () => b;
    b.limit = () => Promise.resolve({ data: [row], error: null });
    b.maybeSingle = () => Promise.resolve({ data: liveRow, error: null });
    return b;
  };
  return { supabase: { from: () => builder(), rpc: (...a: unknown[]) => rpc(...a) } };
});

import AdminSubscriptionsPage from "./AdminSubscriptionsPage";
import { toast } from "sonner";

const setup = async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AdminSubscriptionsPage />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Immediate…" }));
};

describe("Immediate downgrade safety", () => {
  beforeEach(() => { rpc.mockClear(); liveRow = { ...row }; });

  it("opens modal without calling downgrade, shows identity and consequences", async () => {
    await setup();
    expect(rpc).not.toHaveBeenCalled();
    expect(screen.getByTestId("downgrade-target-id").textContent).toBe(FULL_ID);
    expect(screen.getByText("Paid access ends immediately.")).toBeTruthy();
    expect(screen.getByText(/Credit entitlement changes to Free/)).toBeTruthy();
    expect(screen.getByText(/NOT cancel-at-period-end/)).toBeTruthy();
  });

  it("requires exact phrase", async () => {
    await setup();
    const btn = screen.getByRole("button", { name: /Downgrade to Free Now/ });
    const input = screen.getByLabelText("Confirmation phrase");
    expect(btn).toBeDisabled();
    fireEvent.change(input, { target: { value: "downgrade now" } });
    expect(btn).toBeDisabled();
    fireEvent.change(input, { target: { value: "DOWNGRADE NOW" } });
    expect(btn).toBeEnabled();
  });

  it("closing modal makes zero mutations", async () => {
    await setup();
    fireEvent.click(screen.getByRole("button", { name: "Keep subscription" }));
    await waitFor(() => expect(screen.queryByLabelText("Confirmation phrase")).toBeNull());
    expect(rpc).not.toHaveBeenCalled();
  });

  it("aborts on stale state", async () => {
    await setup();
    liveRow = { ...row, status: "superseded" };
    fireEvent.change(screen.getByLabelText("Confirmation phrase"), { target: { value: "DOWNGRADE NOW" } });
    fireEvent.click(screen.getByRole("button", { name: /Downgrade to Free Now/ }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(rpc).not.toHaveBeenCalled();
  });

  it("calls immediate RPC only after phrase + fresh check", async () => {
    await setup();
    fireEvent.change(screen.getByLabelText("Confirmation phrase"), { target: { value: "DOWNGRADE NOW" } });
    fireEvent.click(screen.getByRole("button", { name: /Downgrade to Free Now/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("admin_downgrade_subscription", { _user_id: FULL_ID, _mode: "immediate" }));
  });

  it("period-end disabled with explanation when no end date", async () => {
    render(<QueryClientProvider client={new QueryClient()}><AdminSubscriptionsPage /></QueryClientProvider>);
    const pe = await screen.findByRole("button", { name: "At period end" });
    expect(pe).toBeDisabled();
    expect(screen.getByText(/period-end unavailable/)).toBeTruthy();
  });
});
