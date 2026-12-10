// @ts-nocheck
// illustrate-story — Hardened Deno entrypoint (Task 2F-1D-D).
// Delegates all authentication, ownership, child-safety moderation, quota/BYOK
// gating, SSRF defense, magic-byte validation, and storage isolation to
// `./handler.ts`.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { buildCorsHeaders, handlePreflight } from "../_shared/cors.ts";
import { resolveHostIpsWithDeno } from "../_shared/dnsResolve.ts";
import { moderateText } from "../_shared/moderation.ts";
import { hasValidImageByok } from "../_shared/quota.ts";
import { checkRateLimits } from "../_shared/rateLimit.ts";
import { loadUserAIContext } from "../_shared/userKeys.ts";
import {
  handleIllustrateStory,
  type IllustrateStoryAdminClient,
} from "./handler.ts";

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Response | Promise<Response>): unknown;
};

Deno.serve(async (req) => {
  const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
  const anonKey = (Deno.env.get("SUPABASE_ANON_KEY") ?? "").trim();
  const serviceKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
  const lovableApiKey = (Deno.env.get("LOVABLE_API_KEY") ?? "").trim();

  return await handleIllustrateStory(req, {
    getCorsHeaders: (r) => buildCorsHeaders(r),
    handlePreflight: (r) => handlePreflight(r),
    supabaseUrl,
    supabaseAnonKey: anonKey,
    lovableApiKey,
    lovableGatewayUrl: (Deno.env.get("LOVABLE_GATEWAY_URL") ?? "").trim() || undefined,
    resolveDns: resolveHostIpsWithDeno,
    authenticateUser: async (token) => {
      if (!supabaseUrl || !anonKey) return null;
      const userClient = createClient(supabaseUrl, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
      const { data, error } = await userClient.auth.getUser(token);
      if (error || !data?.user?.id) return null;
      return { userId: data.user.id };
    },
    getAdminClient: () =>
      createClient(supabaseUrl, serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }) as unknown as IllustrateStoryAdminClient,
    checkRateLimits: (identifier, endpoint, rules) =>
      checkRateLimits(identifier, endpoint, rules),
    hasValidImageByok: (userId) => hasValidImageByok(userId),
    loadUserImageKeys: async (userId) => {
      const ctx = await loadUserAIContext(userId);
      return ctx.imageKeys;
    },
    moderateText: (text, ctx) => moderateText(text, ctx),
  });
});
