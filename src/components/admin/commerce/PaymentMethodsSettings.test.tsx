/** MOCKED frontend tests — Backend Core is not connected; these do not prove backend behavior. */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import { toast } from "sonner";
import PaymentMethodsSettings, { CustomerInstructionsPreview } from "./PaymentMethodsSettings";
import { METHOD_TEMPLATES, accountsForCheckout, bankFieldsFor, paymentSettingsApi, type PaymentMethodConfig } from "@/api/paymentSettings.api";
import { CommerceNotConnectedError, canDeliver, type CommerceOrder } from "@/api/adminCommerce.api";

const wire: PaymentMethodConfig = {
  ...METHOD_TEMPLATES[0], enabled: true,
  accounts: [
    { id: "a1", displayName: "USD", beneficiaryName: "Najmah LLC", bankName: "Bank A", bankCountry: "US", accountOrIban: "IBAN-USD", swiftBic: "SWFT", currencies: ["USD"], countries: [], instructions: "", processingTime: "1-3 days", referenceRequired: true, proofRequired: true, enabled: true },
    { id: "a2", displayName: "EUR", beneficiaryName: "Najmah LLC", bankName: "Bank B", bankCountry: "DE", accountOrIban: "IBAN-EUR", currencies: ["EUR"], countries: [], instructions: "", processingTime: "", referenceRequired: true, proofRequired: false, enabled: true },
  ],
};

describe("PaymentMethodsSettings", () => {
  it("renders all method cards with honest unknown status", () => {
    render(<PaymentMethodsSettings />);
    for (const m of METHOD_TEMPLATES) expect(screen.getByTestId(`method-card-${m.id}`)).toBeInTheDocument();
    expect(screen.queryByText(/^connected$/i)).toBeNull();
    expect(screen.getAllByText("Backend Connection Required").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByRole("button", { name: "Test Connection" })).toBeNull();
  });

  it("enable shows not-connected notice, never success", async () => {
    render(<PaymentMethodsSettings />);
    const card = screen.getByTestId("method-card-paymob");
    fireEvent.click(within(card).getByRole("button", { name: "Enable" }));
    expect(await screen.findByTestId("backend-required")).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("disable requires confirmation with warning", async () => {
    render(<PaymentMethodsSettings />);
    const card = screen.getByTestId("method-card-ach");
    fireEvent.click(within(card).getByRole("button", { name: "Enable" }));
    await screen.findByTestId("backend-required");
    fireEvent.click(within(card).getByRole("button", { name: "Disable" }));
    expect(await screen.findByText(/Existing payments and orders are kept/)).toBeInTheDocument();
  });

  it("configure form shows only relevant bank fields and adds accounts", () => {
    render(<PaymentMethodsSettings />);
    fireEvent.click(within(screen.getByTestId("method-card-ach")).getByRole("button", { name: "Configure" }));
    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect(screen.getByLabelText("Routing / ABA number")).toBeInTheDocument();
    expect(screen.queryByLabelText("SWIFT / BIC")).toBeNull();
    fireEvent.change(screen.getByLabelText("Beneficiary name"), { target: { value: "Najmah" } });
    expect(screen.getByDisplayValue("Najmah")).toBeInTheDocument();
    expect(screen.queryByLabelText(/secret|api key/i)).toBeNull();
    expect(bankFieldsFor("wire_swift")).toEqual({ routing: false, swift: true });
  });

  it("customer preview is currency-specific and never says Paid", () => {
    const { rerender } = render(<CustomerInstructionsPreview method={wire} currency="USD" country="US" amount={9} />);
    expect(screen.getByText("IBAN-USD")).toBeInTheDocument();
    expect(screen.queryByText("IBAN-EUR")).toBeNull();
    expect(screen.getByText(/Payment Under Review/)).toBeInTheDocument();
    expect(screen.queryByText(/\bPaid\b/)).toBeNull();
    rerender(<CustomerInstructionsPreview method={wire} currency="EGP" country="EG" amount={9} />);
    expect(screen.getByTestId("method-hidden")).toBeInTheDocument();
    expect(accountsForCheckout(wire, "EUR", "DE").map((a) => a.id)).toEqual(["a2"]);
  });

  it("gateway preview has no fake checkout link", () => {
    render(<CustomerInstructionsPreview method={{ ...METHOD_TEMPLATES[4], enabled: true }} currency="EGP" country="EG" amount={9} />);
    expect(screen.getByText(/not yet connected/i)).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("api throws not-connected without network", async () => {
    await expect(paymentSettingsApi.list()).rejects.toBeInstanceOf(CommerceNotConnectedError);
    await expect(paymentSettingsApi.testConnection("paymob")).rejects.toBeInstanceOf(CommerceNotConnectedError);
  });

  it("receipt alone / verification without approval never unlocks delivery", () => {
    const o = { payment: { status: "under_review" }, approval: { status: "approved" }, eligibility: { canFulfill: true } } as unknown as CommerceOrder;
    expect(canDeliver(o)).toBe(false);
    expect(canDeliver({ ...o, payment: { ...o.payment, status: "verified" }, approval: { status: "not_approved" } } as CommerceOrder)).toBe(false);
  });

  it("double click on enable sends one request", async () => {
    const spy = vi.spyOn(paymentSettingsApi, "toggle");
    render(<PaymentMethodsSettings />);
    const btn = within(screen.getByTestId("method-card-paddle")).getByRole("button", { name: "Enable" });
    fireEvent.click(btn); fireEvent.click(btn);
    await screen.findByTestId("backend-required");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
