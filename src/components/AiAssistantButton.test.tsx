import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: mocks.getSession } },
}));
vi.mock("@/lib/env", () => ({
  env: { supabaseUrl: "https://project.supabase.co", supabaseKey: "public-anon-key" },
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { language: "en", dir: () => "ltr", changeLanguage: vi.fn() },
  }),
}));

import AiAssistantButton from "./AiAssistantButton";

function openAndSend(text: string) {
  render(<AiAssistantButton />);
  fireEvent.click(screen.getByLabelText("ai_assistant.open"));
  fireEvent.change(screen.getByPlaceholderText("ai_assistant.placeholder"), { target: { value: text } });
  fireEvent.click(screen.getByLabelText("ai_assistant.send"));
}

describe("AiAssistantButton (signed-in only)", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("guests are asked to sign in and nothing is sent", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: null } });
    openAndSend("hello");
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("paywall.sign_in_required", expect.anything()));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("signed-in users send their session token, never the anon key", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: { access_token: "user-session-token" } } });
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
    openAndSend("hello");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBe("Bearer user-session-token");
    expect(init.headers.Authorization).not.toContain("public-anon-key");
    // A 401 from the server (expired session) prompts sign-in again.
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("paywall.sign_in_required", expect.anything()));
  });
});
