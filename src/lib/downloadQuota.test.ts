import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn(), select: vi.fn(), eq: vi.fn(), gte: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from } }));
vi.mock("@/api/client", () => ({ axiosInstance: {} }));
import { getTodayDownloadCount } from "./storyDownloads";

describe("deletion-resistant download quota", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const query = { select: mocks.select, eq: mocks.eq, gte: mocks.gte };
    mocks.from.mockReturnValue(query);
    mocks.select.mockReturnValue(query);
    mocks.eq.mockReturnValue(query);
    mocks.gte.mockResolvedValue({ count: 3, error: null });
  });
  it("counts protected download events rather than deletable visible history", async () => {
    expect(await getTodayDownloadCount("user-a")).toBe(3);
    expect(mocks.from).toHaveBeenCalledWith("usage_events");
    expect(mocks.eq).toHaveBeenCalledWith("event_type", "DOWNLOAD_QUOTA_RECORDED");
  });
  it("restricts the count to the requested account", async () => {
    await getTodayDownloadCount("user-a");
    expect(mocks.eq).toHaveBeenCalledWith("user_id", "user-a");
  });
});