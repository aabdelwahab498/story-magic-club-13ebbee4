import { renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useIllustrations } from "./useIllustrations";
import { fetchIllustrations } from "@/api/illustrations.api";
import React from "react";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: [], error: null }) }) }) }) },
}));

vi.mock("@/api/illustrations.api", () => ({
  fetchIllustrations: vi.fn(),
}));

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

describe("useIllustrations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryClient.clear();
  });

  it("should fetch illustrations successfully", async () => {
    const mockData = {
      jobStatus: "COMPLETED",
      totalPages: 1,
      completedPages: 1,
      failedPages: 0,
      illustrations: [{ pageNumber: 1, imageUrl: "test.jpg", status: "COMPLETED" }],
    } as never;
    vi.mocked(fetchIllustrations).mockResolvedValueOnce(mockData);

    const { result } = renderHook(() => useIllustrations("123"), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data).toEqual(mockData);
    expect(fetchIllustrations).toHaveBeenCalledWith("123");
  });
});
