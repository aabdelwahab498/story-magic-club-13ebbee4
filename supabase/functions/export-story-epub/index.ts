// export-story-epub — Generate an EPUB 3.0 of an AI story (text + per-page illustrations).
// Stores in `story-epubs` bucket under `<story.user_id>/<title>-<storyId8>.epub` and returns a signed URL.
//
// Security hardening (Task 2F-1D-A):
//   - All authentication, POST enforcement, pre/post-Stage A owner/admin
//     checks, story ownership enforcement, and SSRF-safe illustration fetching
//     live in `./handler.ts` + `../_shared/safeImageFetch.ts`.
//   - Zero raw `fetch()` calls on image URLs exist in this entrypoint.

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import JSZip from "https://esm.sh/jszip@3.10.1";
import { buildCorsHeaders, handlePreflight } from "../_shared/cors.ts";
import { resolveHostIpsWithDeno } from "../_shared/dnsResolve.ts";
import { checkRateLimits } from "../_shared/rateLimit.ts";
import {
  handleExportStoryEpub,
  type EpubAdminClient,
  type EpubArchiveEntry,
} from "./handler.ts";

declare const Deno: {
  env: {
    get(key: string): string | undefined;
  };
};

async function packEpubWithJsZip(
  entries: EpubArchiveEntry[],
): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const entry of entries) {
    if (typeof entry.data === "string") {
      if (entry.storeUncompressed) {
        zip.file(entry.path, entry.data, { compression: "STORE" });
      } else {
        zip.file(entry.path, entry.data);
      }
    } else if (entry.storeUncompressed) {
      zip.file(entry.path, entry.data, { compression: "STORE" });
    } else {
      zip.file(entry.path, entry.data);
    }
  }
  return await zip.generateAsync({
    type: "uint8array",
    mimeType: "application/epub+zip",
  });
}

serve(async (req: Request) => {
  const pre = handlePreflight(req);
  if (pre) return pre;

  const corsHeaders = buildCorsHeaders(req);
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const extraTrustedImageHosts =
    Deno.env.get("EPUB_TRUSTED_IMAGE_HOSTS") ??
    Deno.env.get("PDF_TRUSTED_IMAGE_HOSTS") ??
    "";

  return await handleExportStoryEpub(req, {
    supabaseUrl,
    supabaseAnonKey,
    extraTrustedImageHosts,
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
      return await checkRateLimits(`u:${userId}`, "export-story-epub", [
        { windowSec: 60, max: 2 },
        { windowSec: 3600, max: 10 },
      ]);
    },
    createAdminClient: () => {
      return createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }) as unknown as EpubAdminClient;
    },
    packEpubZip: packEpubWithJsZip,
    resolveDns: resolveHostIpsWithDeno,
    requirePinnedExternalTransport: true,
  });
});
