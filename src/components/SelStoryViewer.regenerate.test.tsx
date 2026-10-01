import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const invoke = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "u1" } } }) }, functions: { invoke: (...a: unknown[]) => invoke(...a) } },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
// Free plan — Regenerate must not be paid-gated in the client.
vi.mock("@/hooks/useSubscription", () => ({
  useSubscription: () => ({ canIllustrate: true, canExportPdf: true, canAudio: true, tier: "free", loading: false }),
}));
const illustrateMock = vi.fn();
const regenMock = vi.fn();
vi.mock("@/lib/selStoryApi", async () => {
  const actual = await vi.importActual<typeof import("@/lib/selStoryApi")>("@/lib/selStoryApi");
  return { ...actual, illustrateSelStory: (...a: unknown[]) => illustrateMock(...a), regenerateSelStoryPage: (...a: unknown[]) => regenMock(...a) };
});
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (_k: string, d?: string) => d ?? _k, i18n: { language: "en" } }) }));

import { SelStoryViewer } from "./SelStoryViewer";
import type { SelStoryResponse } from "@/lib/selStoryApi";

const mk = (img2: string | undefined): SelStoryResponse => ({
  story_id: "s1", title: "T",
  pages: [
    { index: 1, text: "One", emotionTag: "calm", illustrationPrompt: "p1", imageUrl: "https://img/1.png" },
    { index: 2, text: "Two", emotionTag: "joy", illustrationPrompt: "p2", imageUrl: img2 },
  ],
  sel_outcome: { skill: "x", emotion: "y", statement: "z" }, character_visual_hash: "h", age_band: "6-8",
  quality: { total: 22, passed: true, scores: {} }, safety: { passed: true, violations: [] }, length: { passed: true, pageCount: 2 }, passed: true, regeneration_count: 0,
});
const view = (s: SelStoryResponse) => render(<MemoryRouter><SelStoryViewer story={s} onBack={() => {}} /></MemoryRouter>);

describe("customer single-page Regenerate", () => {
  beforeEach(() => { illustrateMock.mockReset(); regenMock.mockReset(); invoke.mockReset(); });

  it("shows Regenerate on a completed page (Free plan) and never auto-regenerates", async () => {
    view(mk("https://img/2.png"));
    expect(screen.getByTestId("regenerate-page-button")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(regenMock).not.toHaveBeenCalled();
    expect(illustrateMock).not.toHaveBeenCalled();
  });

  it("click calls the Backend Core adapter with storyId + pageNumber, disables while busy, updates the image", async () => {
    let release: (v: unknown) => void = () => {};
    regenMock.mockImplementation(() => new Promise((r) => { release = r; }));
    view(mk("https://img/2.png"));
    const btn = screen.getByTestId("regenerate-page-button") as HTMLButtonElement;
    fireEvent.click(btn);
    await waitFor(() => expect(btn.disabled).toBe(true));
    fireEvent.click(btn); fireEvent.click(btn);
    expect(regenMock).toHaveBeenCalledTimes(1);
    expect(regenMock).toHaveBeenCalledWith("s1", 1);
    release({ storyId: "s1", illustrations: [{ index: 1, imageUrl: "https://img/1-new.png", status: "ready" }] });
    await waitFor(() => expect((screen.getByAltText("p1") as HTMLImageElement).src).toBe("https://img/1-new.png"));
    expect(btn.disabled).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("failure keeps the current image and allows another try", async () => {
    regenMock.mockRejectedValueOnce(new Error("busy"));
    view(mk("https://img/2.png"));
    const btn = screen.getByTestId("regenerate-page-button") as HTMLButtonElement;
    fireEvent.click(btn);
    await waitFor(() => expect(btn.disabled).toBe(false));
    expect((screen.getByAltText("p1") as HTMLImageElement).src).toBe("https://img/1.png");
    regenMock.mockResolvedValueOnce({ storyId: "s1", illustrations: [{ index: 1, imageUrl: null, status: "failed" }] });
    fireEvent.click(btn);
    await waitFor(() => expect(regenMock).toHaveBeenCalledTimes(2));
    expect((screen.getByAltText("p1") as HTMLImageElement).src).toBe("https://img/1.png");
  });

  it("missing page uses the retry/illustrate flow, not regenerate", async () => {
    illustrateMock.mockResolvedValue({ storyId: "s1", illustrations: [{ index: 2, imageUrl: "https://img/2.png", status: "ready" }] });
    view(mk(undefined));
    await waitFor(() => expect(illustrateMock).toHaveBeenCalledTimes(1));
    expect((illustrateMock.mock.calls[0][0] as { pages: { index: number }[] }).pages.map((p) => p.index)).toEqual([2]);
    expect(regenMock).not.toHaveBeenCalled();
  });
});
