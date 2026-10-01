// Full-story narration + video manifest client helpers.
// Adapter boundary — backed by Supabase edge functions until Backend Core
// media endpoints are live.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { requestCanonicalNarration, fetchAudio } from "@/api/audio.api";

export interface FullNarrationResult {
  audio_url: string;
  pages: number;
  page_weights: number[];
  bytes: number;
}

/**
 * Trigger full multi-page narration for a saved AI story.
 * Stitches all pages into one MP3, stores in story-audio bucket and writes
 * `audio_url` on ai_story_history. Returns the audio URL + per-page weights.
 */
export const useGenerateFullNarration = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: { storyId: string; character?: string }): Promise<FullNarrationResult> => {
      // Persisted story → Backend Core is the only narration authority.
      const audio_url = await requestCanonicalNarration(args.storyId);
      return { audio_url, pages: 0, page_weights: [], bytes: 0 };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ai-story-history"] });
      qc.invalidateQueries({ queryKey: ["my_ai_stories"] });
      qc.invalidateQueries({ queryKey: ["my_ai_stories_page"] });
      toast.success("Narration ready 🎧");
    },
    onError: (e: Error) => {
      const msg = e.message || "Narration failed";
      toast.error(msg);
    },
  });
};

export interface ClassicNarrationResult {
  audio_url: string;
  language: string;
  pages: { text: string; image_url: string | null }[];
  page_weights: number[];
  bytes: number;
}

/**
 * Admin/editor: generate stitched narration for a CLASSIC published story.
 * Persists `stories.audio_url` so every reader sees the play button.
 */
export const useGenerateClassicNarration = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (args: {
      storyId: string;
      language?: string;
      character?: string;
    }): Promise<ClassicNarrationResult> => {
      const { data, error } = await supabase.functions.invoke("narrate-classic-story", {
        body: {
          storyId: args.storyId,
          language: args.language ?? "en",
          character: args.character ?? "",
        },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.message || data.error);
      return data as ClassicNarrationResult;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["story"] });
      qc.invalidateQueries({ queryKey: ["stories"] });
      toast.success("Narration ready 🎧");
    },
    onError: (e: Error) => {
      toast.error(e.message || "Narration failed");
    },
  });
};


// ─────────────────────────────────────────────────────────────────────────────
// Edge TTS (free MP3 download, no API key). Uses Microsoft Edge Read Aloud
// via the `narrate-story-edge` function. Always returns HTTP 200 with a
// structured `{ success, code?, message?, url? }` body.
// ─────────────────────────────────────────────────────────────────────────────

export type StoryMp3Status = "success" | "cached" | "fallback";

/** Coarse-grained phase the caller can render in the UI. */
export type TtsProgressPhase =
  | "queued"       // request queued, waiting for server
  | "generating"   // primary provider synthesizing
  | "retrying"     // primary failed, fallback provider being tried
  | "finalizing"   // audio uploaded, URL being returned
  | "ready"        // audio available
  | "cached";      // served from cache (no synthesis)

export interface TtsProgressEvent {
  phase: TtsProgressPhase;
  /** Human-readable label (already localized-neutral). */
  message: string;
  /** Attempt index for the retry phase, if applicable. */
  attempt?: number;
}

export interface StoryMp3Result {
  url: string;
  voice: string;
  provider: string;
  providersAttempted: string[];
  status: StoryMp3Status;
  cached: boolean;
  bytes?: number;
  duration?: number;
  chunkCount?: number;
  cacheKey?: string;
}

export class StoryMp3Error extends Error {
  code: string;
  retryable: boolean;
  provider?: string;
  constructor(code: string, message: string, opts?: { retryable?: boolean; provider?: string }) {
    super(message);
    this.code = code;
    this.name = "StoryMp3Error";
    this.retryable = opts?.retryable ?? true;
    this.provider = opts?.provider;
  }
}

export interface GenerateStoryMp3Options {
  onProgress?: (evt: TtsProgressEvent) => void;
  signal?: AbortSignal;
}

export async function generateStoryMp3(
  args: {
    text: string;
    language: string;
    voice?: string;
    storyId?: string;
  },
  options: GenerateStoryMp3Options = {},
): Promise<StoryMp3Result> {
  const emit = (evt: TtsProgressEvent) => {
    try { options.onProgress?.(evt); } catch { /* consumer errors must not break TTS */ }
  };
  emit({ phase: "queued", message: "Queued for narration…" });
  
  const genTimer = setTimeout(
    () => emit({ phase: "generating", message: "Generating narration audio…" }),
    250,
  );

  if (args.storyId) {
    // Persisted authenticated story → Backend Core only, no Edge fallback.
    let url: string;
    try {
      const existing = await fetchAudio(args.storyId).catch(() => null);
      const wasReady = existing?.status === "COMPLETED" && !!existing.audioUrl;
      url = await requestCanonicalNarration(args.storyId);
      clearTimeout(genTimer);
      if (wasReady) emit({ phase: "cached", message: "Loaded from cache." });
      emit({ phase: "finalizing", message: "Preparing download…" });
      emit({ phase: "ready", message: "Audio ready." });
      return {
        url, voice: "", provider: "backend-core", providersAttempted: ["backend-core"],
        status: wasReady ? "cached" : "success", cached: wasReady,
      };
    } catch (e) {
      clearTimeout(genTimer);
      throw new StoryMp3Error("audio_failed", (e as Error)?.message || "Audio generation failed. Please try again.");
    }
  }

  const { data, error } = await supabase.functions.invoke("narrate-story-edge", {
    body: args,
  });
  clearTimeout(genTimer);
  if (error) {
    throw new StoryMp3Error(
      "network_error",
      "Could not reach the audio service. Please try again.",
    );
  }
  if (!data || data.success !== true) {
    throw new StoryMp3Error(
      data?.code || "unknown",
      data?.message || "Audio generation failed. Please try again.",
      { retryable: data?.retryable ?? true, provider: data?.provider },
    );
  }
  const status = (data.status as StoryMp3Status) ?? "success";
  const providersAttempted: string[] = data.providersAttempted ?? [data.provider];
  if (status === "cached") {
    emit({ phase: "cached", message: "Loaded from cache." });
  } else if (status === "fallback") {
    emit({
      phase: "retrying",
      message: `Primary voice unavailable — used ${data.provider}.`,
      attempt: providersAttempted.length,
    });
  }
  emit({ phase: "finalizing", message: "Preparing download…" });
  const result: StoryMp3Result = {
    url: data.audioUrl as string,
    voice: data.voice as string,
    provider: data.provider as string,
    providersAttempted,
    status,
    cached: status === "cached",
    bytes: data.fileSize,
    duration: data.duration,
    chunkCount: data.chunkCount,
    cacheKey: data.cacheKey,
  };
  emit({ phase: "ready", message: "Audio ready." });
  return result;
}


export async function downloadStoryMp3(url: string, filename: string) {
  const res = await fetch(url);
  if (!res.ok) throw new StoryMp3Error("download_failed", "Could not download the audio file.");
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objUrl;
  a.download = filename;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
}


