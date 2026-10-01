import { describe, it, expect, vi, beforeEach } from "vitest";
const post = vi.fn(); const get = vi.fn(); const invoke = vi.fn();
vi.mock("@/api/client", () => ({ axiosInstance: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) } }));
vi.mock("./client", () => ({ axiosInstance: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
import { illustrateSelStory, regenerateSelStoryPage } from "@/lib/selStoryApi";

const st = (jobStatus: string, pages: Array<[number, string, string?]>) => ({ data: { jobStatus, totalPages: pages.length, illustrations: pages.map(([pageNumber, status, imageUrl]) => ({ pageNumber, status, imageUrl })) } });
const input = (idx: number[]) => ({ storyId: "s1", pages: idx.map((index) => ({ index, illustrationPrompt: "p", emotionTag: "e" })) });
const fast = { pollMs: 1, timeoutMs: 2000 };

describe("illustration convergence (Backend Core only)", () => {
  beforeEach(() => { post.mockReset(); get.mockReset(); invoke.mockReset(); post.mockResolvedValue({ data: { storyId: "s1", status: "QUEUED" } }); });

  it("initial generation posts /illustrations, polls GET, never invokes illustrate-story", async () => {
    get.mockResolvedValueOnce(st("NONE", [])).mockResolvedValueOnce(st("GENERATING", [[1, "PENDING"]])).mockResolvedValue(st("COMPLETED", [[1, "COMPLETED", "u1"], [2, "COMPLETED", "u2"]]));
    const r = await illustrateSelStory(input([1, 2]), {}, fast);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/media/stories/s1/illustrations");
    expect(get).toHaveBeenCalledWith("/media/stories/s1/illustrations");
    expect(invoke).not.toHaveBeenCalled();
    expect(r.illustrations).toEqual([{ index: 1, imageUrl: "u1", status: "ready" }, { index: 2, imageUrl: "u2", status: "ready" }]);
  });

  it("failed batch uses /retry, not a full generation", async () => {
    get.mockResolvedValueOnce(st("FAILED", [[1, "COMPLETED", "u1"], [2, "FAILED"]])).mockResolvedValue(st("COMPLETED", [[1, "COMPLETED", "u1"], [2, "COMPLETED", "u2"]]));
    await illustrateSelStory(input([2]), {}, fast);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/media/stories/s1/illustrations/retry");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("completed pages are never regenerated (no POST)", async () => {
    get.mockResolvedValue(st("COMPLETED", [[1, "COMPLETED", "u1"]]));
    const r = await illustrateSelStory(input([1]), {}, fast);
    expect(post).not.toHaveBeenCalled();
    expect(r.illustrations[0].status).toBe("ready");
  });

  it("running job is polled, not re-posted", async () => {
    get.mockResolvedValueOnce(st("GENERATING", [[1, "PENDING"]])).mockResolvedValue(st("FAILED", [[1, "FAILED"]]));
    const r = await illustrateSelStory(input([1]), {}, fast);
    expect(post).not.toHaveBeenCalled();
    expect(r.illustrations[0]).toMatchObject({ index: 1, imageUrl: null, status: "failed", error: "illustration_failed" });
  });

  it("single-page regenerate uses /:page/regenerate", async () => {
    get.mockResolvedValue(st("COMPLETED", [[3, "COMPLETED", "u3"]]));
    const r = await regenerateSelStoryPage("s1", 3, fast);
    expect(post).toHaveBeenCalledWith("/media/stories/s1/illustrations/3/regenerate");
    expect(r.illustrations[0]).toEqual({ index: 3, imageUrl: "u3", status: "ready" });
    expect(invoke).not.toHaveBeenCalled();
  });
});
