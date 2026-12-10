// batch-download-stories — Bundle a user's AI stories into a ZIP.
// Supports: cancellation (cancel_requested flag), per-story failure tracking,
// and retry mode via storyIds[]. Returns jobId immediately; processing runs
// in the background and publishes progress on public.batch_export_jobs.
//
// Security hardening (Task 2F-1D-B):
//   - All POST enforcement, Bearer JWT authentication, pre/post-Stage A
//     admin/owner verification, story ownership checks, and Storage-only asset
//     retrieval live in `./handler.ts`.
//   - Zero raw `fetch()` calls exist in this entrypoint or handler.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import JSZip from "https://esm.sh/jszip@3.10.1";
import { buildCorsHeaders, handlePreflight } from "../_shared/cors.ts";
import { checkRateLimits } from "../_shared/rateLimit.ts";
import {
  handleBatchDownloadStories,
  type BatchDownloadAdminClient,
  type BatchZipEntry,
} from "./handler.ts";

declare const Deno: {
  env: {
    get(key: string): string | undefined;
  };
};

declare const EdgeRuntime:
  | {
      waitUntil(p: Promise<unknown>): void;
    }
  | undefined;

async function packZipWithJsZip(
  entries: BatchZipEntry[],
): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const entry of entries) {
    if (typeof entry.data === "string") {
      zip.file(entry.path, entry.data);
    } else {
      zip.file(entry.path, entry.data);
    }
  }
  return await zip.generateAsync({ type: "uint8array" });
}

serve(async (req: Request) => {
  const pre = handlePreflight(req);
  if (pre) return pre;

  const corsHeaders = buildCorsHeaders(req);
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  return await handleBatchDownloadStories(req, {
    supabaseUrl,
    supabaseAnonKey,
    corsHeaders,
    verifyUserToken: async (token: string) => {
      if (!supabaseUrl || !supabaseAnonKey) return null;
      const userClient = createClient(supabaseUrl, supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
      const { data, error } = await userClient.auth.getUser(token);
      if (error || !data?.user?.id) return null;
      return { id: data.user.id };
    },
    checkRateLimit: async (userId: string) => {
      return await checkRateLimits(`u:${userId}`, "batch-download-stories", [
        { windowSec: 300, max: 4 },
        { windowSec: 86400, max: 20 },
      ]);
    },
    createAdminClient: () => {
      return createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }) as unknown as BatchDownloadAdminClient;
    },
    packZip: packZipWithJsZip,
    scheduleBackground: (work: Promise<void>) => {
      if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) {
        EdgeRuntime.waitUntil(work);
      } else {
        work.catch(() => {
          /* job failure is recorded inside processBatchDownloadJob */
        });
      }
    },
  });
});
