import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import CommerceControlCenter from "./CommerceControlCenter";

describe("CommerceControlCenter", () => {
  const renderIt = () => render(<MemoryRouter><CommerceControlCenter /></MemoryRouter>);

  it("shows all six quick actions with correct deep links", () => {
    renderIt();
    const expected: Record<string, string> = {
      "Manage Payment Methods": "/admin/dashboard/commerce?tab=payment-methods",
      "Verify Payments": "/admin/dashboard/commerce?tab=payments",
      "Activate Subscription": "/admin/dashboard/commerce?action=activate-subscription",
      "Give Course Access": "/admin/dashboard/commerce?action=give-course",
      "Send Invitation": "/admin/dashboard/commerce?action=invite-customer",
      "Find Customer": "/admin/dashboard/commerce?tab=customers",
    };
    for (const [title, href] of Object.entries(expected)) {
      expect(screen.getByText(title).closest("a")).toHaveAttribute("href", href);
    }
  });

  it("never shows fabricated numbers in status cards", () => {
    renderIt();
    expect(screen.getAllByText("Not yet connected")).toHaveLength(6);
    expect(screen.queryByText(/success/i)).toBeNull();
  });
});
