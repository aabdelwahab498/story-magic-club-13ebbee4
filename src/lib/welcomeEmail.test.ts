import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: mocks.invoke } } }));

import { requestWelcomeEmailOnce } from "./welcomeEmail";

describe("requestWelcomeEmailOnce", () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.invoke.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
  });

  it("never sends a recipient address; the server uses the session's own email", () => {
    requestWelcomeEmailOnce("user-1", "ar");
    expect(mocks.invoke).toHaveBeenCalledWith("send-welcome-email", { body: { language: "ar" } });
    const body = mocks.invoke.mock.calls[0][1].body;
    expect(body).not.toHaveProperty("email");
    expect(body).not.toHaveProperty("name");
  });

  it("asks only once per user from the same browser", () => {
    requestWelcomeEmailOnce("user-1", "en");
    requestWelcomeEmailOnce("user-1", "en");
    requestWelcomeEmailOnce("user-2", "en");
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });
});
