/**
 * Pure Web-Standard handler for `illustrate-story` (Task 2F-1D-D hardened).
 *
 * Security invariants:
 * - POST-only (OPTIONS preflight preserved).
 * - Strict Bearer JWT authentication BEFORE body parsing or service-role DB access;
 *   rejects public `SUPABASE_ANON_KEY` tokens.
 * - Bounded request body (64 KiB) + strict validation on `storyId`
 *   (`isSafeResourceId`), `trigger`, `idempotencyKey`, and integer `page.index` (1..32).
 * - Stage A-compatible privileged role check (`queryUserIsAdminOrOwner`).
 * - Strict story & child ownership checks (`ai_story_history.user_id` and
 *   `child_profiles.user_id`); cross-user illustration queries are impossible.
 * - Mandatory child-safety screening (deterministic pre-filter + optional LLM
 *   moderation hook) BEFORE debiting credits or calling image providers.
 * - Fail-closed rate limiting (never bypassed by prior batch state).
 * - Idempotency check BEFORE credit debiting + intra-isolate per-(userId, storyId)
 *   concurrency lock to prevent duplicate generation / double-debit races.
 * - Strict BYOK isolation: when `usingByok` is true, platform-paid
 *   `LOVABLE_API_KEY` is NEVER invoked; only the user's allowlisted BYOK image
 *   providers are used, and unauthenticated third-party Pollinations is disabled.
 * - SSRF-proof provider requests: canonical HTTPS endpoints only,
 *   `redirect: "manual"`, 30s timeout, bounded response byte caps, and strict
 *   PNG/JPEG/WebP/GIF magic-byte validation prior to storage upload.
 * - Redacted error responses and logs with `Cache-Control: no-store`.
 */

import {
  CANONICAL_IMAGE_ENDPOINTS,
  checkIllustrationSafetyInput,
  decodeBoundedImageBase64,
  DEFAULT_PROVIDER_TIMEOUT_MS,
  detectSafeImageMagic,
  fetchTrustedProvider,
  isValidStoredApiKeyFormat,
  LOVABLE_GATEWAY_URL,
  MAX_IMAGE_BYTES,
  MAX_JSON_RESPONSE_BYTES,
  readBoundedRequestText,
  readBoundedResponseBytes,
  redactSecrets,
  resolveCanonicalImageEndpoint,
  TRUSTED_IMAGE_HOSTS,
  validateTrustedProviderUrl,
} from "../_shared/byokCore.ts";
import {
  extractStrictBearerToken,
  isPublicAnonKeyToken,
  isSafeResourceId,
  queryUserIsAdminOrOwner,
  sanitizeBoundedText,
  type UserRolesReadClient,
} from "../_shared/privilegedRoles.ts";
import {
  rateLimitResponse,
  type RateLimitResult,
  type RateLimitRule,
} from "../_shared/rateLimitCore.ts";
import {
  isPrivateOrIpHost,
  parseTrustedSupabaseOrigin,
} from "../_shared/safeImageFetch.ts";
import {
  resolveStorageDeliveryUrl,
  resolveVerifiedStoryStorageRef,
} from "../_shared/storageUrlCore.ts";

export const ILLUSTRATION_CREDIT_COST = 10;
const MAX_BODY_BYTES = 64 * 1024; // 64 KiB
const MAX_PAGES_PER_REQUEST = 16;
const MAX_PAGE_INDEX = 32;
const SAFE_IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

const ALLOWED_TRIGGERS: ReadonlySet<string> = new Set([
  "user",
  "story_completion",
  "story_recovery",
]);

const ALLOWED_REQUEST_PROVIDERS: ReadonlySet<string> = new Set([
  "lovable_ai",
  "openai",
  "google",
  "stability",
]);

const FORBIDDEN_CUSTOM_ENDPOINT_KEYS = [
  "base_url",
  "baseUrl",
  "provider_url",
  "providerUrl",
  "endpoint",
  "apiBaseUrl",
  "customBaseUrl",
  "gatewayUrl",
] as const;

const ILLUSTRATION_RATE_LIMITS: RateLimitRule[] = [
  { max: 4, windowSec: 60 },
  { max: 30, windowSec: 3600 },
  { max: 120, windowSec: 86400 },
];

const DEFAULT_STYLE =
  "soft watercolor children's picture book illustration, warm lighting, expressive friendly characters, gentle pastel palette";

/** Intra-isolate concurrency guard preventing duplicate generation races. */
const inFlightStoryLocks = new Set<string>();

export interface IllustrationPageInput {
  index: number;
  illustrationPrompt?: string;
  text?: string;
  emotionTag?: string;
}

export interface CharacterProfileInput {
  name?: string;
  age?: number;
  gender?: string;
  hairColor?: string;
  hairStyle?: string;
  eyeColor?: string;
  skinTone?: string;
  favoriteColor?: string;
  outfit?: string;
  accessory?: string;
}

export interface UserByokImageKey {
  provider: "openai" | "google" | "stability";
  apiKey: string;
  model?: string;
  baseUrl?: string;
}

export interface ModerationHookResult {
  outcome?: "approved" | "rejected" | "unavailable";
  allowed: boolean;
  severity?: string;
  categories?: string[];
}

export interface IllustrateStoryAdminClient extends UserRolesReadClient {
  from(table: string): any;
  rpc(
    fn: string,
    args?: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { message?: string } | null }>;
  storage: {
    getBucket?: (
      bucketId: string,
    ) => Promise<{ data?: { public?: boolean } | null; error?: unknown }>;
    from(bucket: string): {
      upload(
        path: string,
        body: Uint8Array,
        options: { contentType: string; upsert: boolean },
      ): Promise<{ error: { message?: string } | null }>;
      createSignedUrl?: (
        path: string,
        expiresIn: number,
        options?: { download?: string | boolean },
      ) => Promise<{
        data?: { signedUrl?: string } | null;
        error?: { message?: string } | null;
      }>;
      getPublicUrl(path: string): { data: { publicUrl: string } };
    };
  };
}

export interface IllustrateStoryDeps {
  getCorsHeaders: (req: Request) => Record<string, string>;
  handlePreflight: (req: Request) => Response | null;
  supabaseUrl?: string;
  supabaseAnonKey: string;
  lovableApiKey?: string;
  lovableGatewayUrl?: string;
  authenticateUser: (token: string) => Promise<{ userId: string } | null>;
  getAdminClient: () => IllustrateStoryAdminClient;
  checkRateLimits: (
    identifier: string,
    endpoint: string,
    rules: RateLimitRule[],
  ) => Promise<RateLimitResult>;
  hasValidImageByok: (userId: string) => Promise<boolean>;
  loadUserImageKeys: (userId: string) => Promise<UserByokImageKey[]>;
  moderateText?: (
    text: string,
    ctx?: { childAge?: number },
  ) => Promise<ModerationHookResult>;
  fetchImpl?: typeof fetch;
  resolveDns?: (hostname: string) => Promise<string[]>;
  providerTimeoutMs?: number;
}

function jsonResponse(
  body: unknown,
  status: number,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function stableSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h % 999999) + 1;
}

function colorPaletteFor(emotion: string): string {
  const e = (emotion ?? "").toLowerCase();
  if (e.includes("calm") || e.includes("peace")) return "soft lavender, sky blue, warm cream";
  if (e.includes("brave") || e.includes("courage")) return "warm golden amber, sunrise peach, gentle teal";
  if (e.includes("sad") || e.includes("worry") || e.includes("fear")) return "gentle twilight blue, soft mist, warm candlelit amber";
  if (e.includes("joy") || e.includes("happy") || e.includes("pride")) return "sunny buttercup yellow, meadow green, coral pink";
  return "warm storybook pastels, honey gold, soft sage";
}

function describeCharacter(profile?: CharacterProfileInput | null): string {
  if (!profile) return "A friendly young child protagonist with a consistent storybook appearance.";
  const parts: string[] = [];
  if (profile.name) parts.push(`named ${sanitizeBoundedText(String(profile.name), 40)}`);
  if (typeof profile.age === "number" && Number.isFinite(profile.age) && profile.age >= 1 && profile.age <= 18) {
    parts.push(`${Math.round(profile.age)}-year-old`);
  }
  if (profile.gender) parts.push(sanitizeBoundedText(String(profile.gender), 24));
  if (profile.skinTone) parts.push(`${sanitizeBoundedText(String(profile.skinTone), 32)} skin`);
  if (profile.hairColor || profile.hairStyle) {
    parts.push(
      `${sanitizeBoundedText(String(profile.hairColor ?? ""), 24)} ${sanitizeBoundedText(String(profile.hairStyle ?? ""), 24)} hair`.trim(),
    );
  }
  if (profile.eyeColor) parts.push(`${sanitizeBoundedText(String(profile.eyeColor), 24)} eyes`);
  if (profile.outfit) parts.push(`wearing ${sanitizeBoundedText(String(profile.outfit), 60)}`);
  else if (profile.favoriteColor) parts.push(`wearing a cozy ${sanitizeBoundedText(String(profile.favoriteColor), 24)} outfit`);
  if (profile.accessory) parts.push(`with ${sanitizeBoundedText(String(profile.accessory), 40)}`);
  return parts.length > 0
    ? `Main character: ${parts.join(", ")}.`
    : "A friendly young child protagonist with a consistent storybook appearance.";
}

interface GeneratedImage {
  ok: boolean;
  bytes?: Uint8Array;
  mime?: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  ext?: "png" | "jpg" | "webp" | "gif";
  provider: string;
  model: string;
  status?: number;
  code?: string;
}

async function tryLovableImage(
  fetchImpl: typeof fetch,
  lovableKey: string,
  prompt: string,
  timeoutMs: number,
  opts: {
    lovableGatewayUrl?: string;
    resolveDns?: (hostname: string) => Promise<string[]>;
  } = {},
): Promise<GeneratedImage> {
  // eslint-disable-next-line no-control-regex
  if (!lovableKey || /[\u0000-\u0020\u007f]/.test(lovableKey)) {
    return {
      ok: false,
      provider: "lovable_ai",
      model: "none",
      status: 500,
      code: "invalid_api_key_format",
    };
  }
  const gatewayUrlCheck = validateTrustedProviderUrl(
    opts.lovableGatewayUrl ?? LOVABLE_GATEWAY_URL,
    TRUSTED_IMAGE_HOSTS,
  );
  if (!gatewayUrlCheck.ok || !gatewayUrlCheck.url) {
    return {
      ok: false,
      provider: "lovable_ai",
      model: "none",
      status: 400,
      code: "untrusted_url",
    };
  }

  const models = ["google/gemini-2.5-flash-image", "google/gemini-3-pro-image-preview"];
  let lastCode = "provider_unavailable";
  let lastStatus = 502;

  for (const model of models) {
    const fetched = await fetchTrustedProvider(
      fetchImpl,
      gatewayUrlCheck.url,
      TRUSTED_IMAGE_HOSTS,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${lovableKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          modalities: ["image", "text"],
        }),
      },
      timeoutMs,
      opts.resolveDns,
    );
    if (fetched.ok === false) {
      lastCode = fetched.reason;
      lastStatus = fetched.reason === "timeout" ? 504 : 502;
      continue;
    }
    const r = fetched.response;
    if (!r.ok) {
      try {
        await r.body?.cancel();
      } catch {
        /* ignore */
      }
      lastStatus = r.status;
      lastCode = `http_${r.status}`;
      continue;
    }

    const bodyRead = await readBoundedResponseBytes(r, MAX_JSON_RESPONSE_BYTES);
    if (bodyRead.ok === false) {
      lastCode = bodyRead.reason;
      lastStatus = 502;
      continue;
    }

    let parsed: any;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8").decode(bodyRead.bytes));
    } catch {
      lastCode = "invalid_json";
      lastStatus = 502;
      continue;
    }

    const imgUrl: string | undefined =
      parsed?.choices?.[0]?.message?.images?.[0]?.image_url?.url ??
      parsed?.choices?.[0]?.message?.content?.find?.((p: any) => p?.type === "image_url")?.image_url?.url;

    if (typeof imgUrl === "string" && imgUrl.startsWith("data:")) {
      const decoded = decodeBoundedImageBase64(imgUrl, MAX_IMAGE_BYTES);
      if (decoded) {
        return {
          ok: true,
          bytes: decoded.bytes,
          mime: decoded.mime,
          ext: decoded.ext,
          provider: "lovable_ai",
          model,
        };
      }
      lastCode = "invalid_image_payload";
      lastStatus = 502;
    } else {
      lastCode = "no_image_in_response";
      lastStatus = 502;
    }
  }

  return {
    ok: false,
    provider: "lovable_ai",
    model: models[0],
    status: lastStatus,
    code: lastCode,
  };
}

async function tryByokImage(
  fetchImpl: typeof fetch,
  k: UserByokImageKey,
  prompt: string,
  timeoutMs: number,
  resolveDns?: (hostname: string) => Promise<string[]>,
): Promise<GeneratedImage> {
  if (!isValidStoredApiKeyFormat(k.apiKey)) {
    return {
      ok: false,
      provider: `byok_${k.provider}`,
      model: k.model ?? "unknown",
      status: 400,
      code: "invalid_api_key_format",
    };
  }

  // Always resolve strictly from canonical allowlist (never trust k.baseUrl).
  const canonicalUrl = resolveCanonicalImageEndpoint(k.provider);
  const canonicalCheck = canonicalUrl
    ? validateTrustedProviderUrl(canonicalUrl, TRUSTED_IMAGE_HOSTS)
    : { ok: false };
  if (!canonicalCheck.ok || !canonicalCheck.url) {
    return {
      ok: false,
      provider: `byok_${k.provider}`,
      model: k.model ?? "unknown",
      status: 400,
      code: "provider_not_allowed",
    };
  }

  if (k.provider === "openai") {
    const model = k.model || "gpt-image-1";
    const fetched = await fetchTrustedProvider(
      fetchImpl,
      CANONICAL_IMAGE_ENDPOINTS.openai,
      TRUSTED_IMAGE_HOSTS,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${k.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          prompt,
          size: "1024x1024",
          response_format: "b64_json",
        }),
      },
      timeoutMs,
      resolveDns,
    );
    if (fetched.ok === false) {
      return {
        ok: false,
        provider: "openai_byok",
        model,
        status: fetched.reason === "timeout" ? 504 : 502,
        code: fetched.reason,
      };
    }
    const r = fetched.response;
    if (!r.ok) {
      try {
        await r.body?.cancel();
      } catch {
        /* ignore */
      }
      return { ok: false, provider: "openai_byok", model, status: r.status, code: `http_${r.status}` };
    }
    const bodyRead = await readBoundedResponseBytes(r, MAX_JSON_RESPONSE_BYTES);
    if (bodyRead.ok === false) {
      return { ok: false, provider: "openai_byok", model, status: 502, code: bodyRead.reason };
    }
    try {
      const data = JSON.parse(new TextDecoder("utf-8").decode(bodyRead.bytes));
      const b64 = data?.data?.[0]?.b64_json;
      if (typeof b64 === "string") {
        const decoded = decodeBoundedImageBase64(b64, MAX_IMAGE_BYTES);
        if (decoded) {
          return { ok: true, ...decoded, provider: "openai_byok", model };
        }
      }
      return { ok: false, provider: "openai_byok", model, status: 502, code: "invalid_image_payload" };
    } catch {
      return { ok: false, provider: "openai_byok", model, status: 502, code: "invalid_json" };
    }
  }

  if (k.provider === "google") {
    const model = k.model || "gemini-2.5-flash-image";
    const fetched = await fetchTrustedProvider(
      fetchImpl,
      CANONICAL_IMAGE_ENDPOINTS.google,
      TRUSTED_IMAGE_HOSTS,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${k.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          modalities: ["image", "text"],
        }),
      },
      timeoutMs,
      resolveDns,
    );
    if (fetched.ok === false) {
      return {
        ok: false,
        provider: "google_byok",
        model,
        status: fetched.reason === "timeout" ? 504 : 502,
        code: fetched.reason,
      };
    }
    const r = fetched.response;
    if (!r.ok) {
      try {
        await r.body?.cancel();
      } catch {
        /* ignore */
      }
      return { ok: false, provider: "google_byok", model, status: r.status, code: `http_${r.status}` };
    }
    const bodyRead = await readBoundedResponseBytes(r, MAX_JSON_RESPONSE_BYTES);
    if (bodyRead.ok === false) {
      return { ok: false, provider: "google_byok", model, status: 502, code: bodyRead.reason };
    }
    try {
      const data = JSON.parse(new TextDecoder("utf-8").decode(bodyRead.bytes));
      const imgUrl = data?.choices?.[0]?.message?.images?.[0]?.image_url?.url;
      if (typeof imgUrl === "string" && imgUrl.startsWith("data:")) {
        const decoded = decodeBoundedImageBase64(imgUrl, MAX_IMAGE_BYTES);
        if (decoded) {
          return { ok: true, ...decoded, provider: "google_byok", model };
        }
      }
      return { ok: false, provider: "google_byok", model, status: 502, code: "invalid_image_payload" };
    } catch {
      return { ok: false, provider: "google_byok", model, status: 502, code: "invalid_json" };
    }
  }

  // stability
  const model = k.model || "stable-image-core";
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("output_format", "webp");
  const fetched = await fetchTrustedProvider(
    fetchImpl,
    CANONICAL_IMAGE_ENDPOINTS.stability,
    TRUSTED_IMAGE_HOSTS,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${k.apiKey}`,
        Accept: "image/*",
      },
      body: form,
    },
    timeoutMs,
    resolveDns,
  );
  if (fetched.ok === false) {
    return {
      ok: false,
      provider: "stability_byok",
      model,
      status: fetched.reason === "timeout" ? 504 : 502,
      code: fetched.reason,
    };
  }
  const r = fetched.response;
  if (!r.ok) {
    try {
      await r.body?.cancel();
    } catch {
      /* ignore */
    }
    return { ok: false, provider: "stability_byok", model, status: r.status, code: `http_${r.status}` };
  }
  const bodyRead = await readBoundedResponseBytes(r, MAX_IMAGE_BYTES);
  if (bodyRead.ok === false) {
    return { ok: false, provider: "stability_byok", model, status: 502, code: bodyRead.reason };
  }
  const detected = detectSafeImageMagic(bodyRead.bytes);
  if (!detected) {
    return { ok: false, provider: "stability_byok", model, status: 502, code: "invalid_image_magic" };
  }
  return {
    ok: true,
    bytes: bodyRead.bytes,
    mime: detected.mime,
    ext: detected.ext,
    provider: "stability_byok",
    model,
  };
}

async function generatePageImage(
  fetchImpl: typeof fetch,
  prompt: string,
  userImageKeys: UserByokImageKey[],
  usingByok: boolean,
  lovableApiKey: string | undefined,
  timeoutMs: number,
  opts: {
    lovableGatewayUrl?: string;
    resolveDns?: (hostname: string) => Promise<string[]>;
  } = {},
): Promise<GeneratedImage> {
  // 1. Always prefer user's BYOK image keys first when present.
  let lastFailure: GeneratedImage = {
    ok: false,
    provider: usingByok ? "byok" : "lovable_ai",
    model: "none",
    status: 503,
    code: "no_provider_configured",
  };

  for (const key of userImageKeys) {
    const res = await tryByokImage(
      fetchImpl,
      key,
      prompt,
      timeoutMs,
      opts.resolveDns,
    );
    if (res.ok) return res;
    lastFailure = res;
  }

  // 2. CRITICAL QUOTA INVARIANT: If this run was authorized via BYOK bypass
  //    (zero platform credits charged), NEVER fall back to platform-paid
  //    LOVABLE_API_KEY!
  if (usingByok) {
    return lastFailure;
  }

  // 3. Platform-paid Lovable AI Gateway (for credit-paying users / admins).
  if (lovableApiKey && lovableApiKey.trim().length > 0) {
    const res = await tryLovableImage(
      fetchImpl,
      lovableApiKey.trim(),
      prompt,
      timeoutMs,
      opts,
    );
    if (res.ok) return res;
    lastFailure = res;
  }

  return lastFailure;
}

async function logLifecycle(
  admin: IllustrateStoryAdminClient,
  payload: {
    event: string;
    storyId: string;
    userId: string;
    idempotencyKey?: string | null;
    pageIndex?: number | null;
    status: string;
    source?: string | null;
    details?: Record<string, unknown>;
    error?: string | null;
  },
): Promise<void> {
  try {
    await admin.from("illustration_job_events").insert({
      story_id: payload.storyId,
      user_id: payload.userId,
      idempotency_key: payload.idempotencyKey ?? null,
      page_index: payload.pageIndex ?? null,
      event: payload.event,
      status: payload.status,
      source: payload.source ?? null,
      details: payload.details ?? {},
      error: payload.error ? redactSecrets(payload.error) : null,
    });
  } catch {
    /* non-blocking observability */
  }
}

async function persistIllustration(
  admin: IllustrateStoryAdminClient,
  storyId: string,
  userId: string,
  page: { index: number; illustrationPrompt: string },
  promptUsed: string,
  imageUrl: string | null,
  status: "ready" | "failed",
  characterVisualHash: string,
  style: string,
): Promise<{ ok: boolean }> {
  try {
    const { error } = await admin.from("generated_illustrations").upsert(
      {
        story_id: storyId,
        user_id: userId,
        page_index: page.index,
        prompt: promptUsed,
        image_url: imageUrl,
        status,
        character_profile_hash: characterVisualHash,
        style,
      },
      { onConflict: "story_id,page_index" },
    );
    return { ok: !error };
  } catch {
    return { ok: false };
  }
}

const STORY_IMAGES_BUCKETS: ReadonlySet<string> = new Set(["story-images"]);

interface IllustrationResultItem {
  index: number;
  imageUrl: string | null;
  status: "ready" | "failed";
  error?: string;
  provider?: string;
  storagePath?: string;
}

interface StoredIllustrationResolution {
  ok: boolean;
  url?: string;
  storagePath?: string;
  bucketPublic?: boolean;
  reason?: string;
}

/**
 * Resolves a stored `story-images` reference (canonical relative path, legacy
 * DB-associated path, public URL, or expired signed URL) into a valid,
 * owner-authorized delivery URL without ever persisting temporary signed URLs
 * back to DB.
 */
async function resolveStoredIllustrationUrl(
  storage: IllustrateStoryAdminClient["storage"],
  storedRef: string,
  ownerUserId: string,
  opts: {
    storyId?: string;
    supabaseUrl?: string;
  } = {},
): Promise<StoredIllustrationResolution> {
  let expectedOrigin = parseTrustedSupabaseOrigin(opts.supabaseUrl) ?? undefined;
  if (!opts.supabaseUrl && /^https:\/\//i.test(storedRef.trim())) {
    try {
      const parsedUrl = new URL(storedRef.trim());
      const host = parsedUrl.hostname.toLowerCase().replace(/\.+$/, "");
      if (
        !isPrivateOrIpHost(host) &&
        (host.endsWith(".supabase.co") || host.endsWith(".supabase.in"))
      ) {
        expectedOrigin = parsedUrl.origin;
      }
    } catch {
      expectedOrigin = undefined;
    }
  }

  const verified = resolveVerifiedStoryStorageRef(storedRef, {
    allowedBuckets: STORY_IMAGES_BUCKETS,
    defaultBucket: "story-images",
    expectedOrigin,
    storyOwnerId: ownerUserId,
    storyId: opts.storyId,
    allowBucketPrefixedPath: true,
    associatedWithVerifiedStoryRecord: true,
  });
  if (!verified.ok || !verified.objectPath) {
    return { ok: false, reason: verified.reason ?? "invalid_storage_ref" };
  }

  const delivery = await resolveStorageDeliveryUrl(
    storage,
    "story-images",
    verified.objectPath,
    {
      expectedOwnerId: ownerUserId,
      allowVerifiedLegacyPath: verified.ownershipMode !== "owner_prefix",
    },
  );
  if (!delivery.ok || !delivery.url) {
    return { ok: false, reason: delivery.reason ?? "url_resolution_failed" };
  }

  return {
    ok: true,
    url: delivery.url,
    storagePath: verified.objectPath,
    bucketPublic: delivery.bucketPublic,
  };
}

interface BatchRefundOutcome {
  ok: boolean;
  refunded: boolean;
}

/**
 * Refunds a failed generation through the production
 * `refund_illustration_credits(_user_id, _amount)` RPC (RETURNS VOID).
 * The per-story ledger RPC from the hardening branch is intentionally not
 * used: this integration ships with no database migrations. Double refunds
 * are prevented by the caller, which refunds only when `creditsCharged` is
 * true for this request.
 */
async function attemptBatchCreditRefund(
  admin: IllustrateStoryAdminClient,
  params: {
    userId: string;
    storyId: string;
    amount: number;
    idempotencyKey: string | null;
    source: string | null;
  },
): Promise<BatchRefundOutcome> {
  try {
    const { error } = await admin.rpc("refund_illustration_credits", {
      _user_id: params.userId,
      _amount: params.amount,
    });
    // RETURNS VOID: success is the absence of an error.
    const data = error ? null : true;
    if (error) {
      await logLifecycle(admin, {
        event: "credit",
        storyId: params.storyId,
        userId: params.userId,
        idempotencyKey: params.idempotencyKey,
        status: "refund_failed",
        source: params.source,
        details: { amount: params.amount },
        error: "refund_rpc_error",
      });
      return { ok: false, refunded: false };
    }
    if (data !== true) {
      await logLifecycle(admin, {
        event: "credit",
        storyId: params.storyId,
        userId: params.userId,
        idempotencyKey: params.idempotencyKey,
        status: "refund_not_applied",
        source: params.source,
        details: { amount: params.amount },
        error: "no_active_charge_refunded",
      });
      return { ok: false, refunded: false };
    }
    await logLifecycle(admin, {
      event: "credit",
      storyId: params.storyId,
      userId: params.userId,
      idempotencyKey: params.idempotencyKey,
      status: "refunded",
      source: params.source,
      details: { amount: params.amount },
    });
    return { ok: true, refunded: true };
  } catch {
    await logLifecycle(admin, {
      event: "credit",
      storyId: params.storyId,
      userId: params.userId,
      idempotencyKey: params.idempotencyKey,
      status: "refund_failed",
      source: params.source,
      details: { amount: params.amount },
      error: "refund_rpc_exception",
    });
    return { ok: false, refunded: false };
  }
}

export async function handleIllustrateStory(
  req: Request,
  deps: IllustrateStoryDeps,
): Promise<Response> {
  const pre = deps.handlePreflight(req);
  if (pre) return pre;

  const corsHeaders = deps.getCorsHeaders(req);
  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405, corsHeaders);
  }

  // 1. Strict Bearer JWT auth BEFORE reading body or creating service-role client.
  const token = extractStrictBearerToken(req.headers.get("Authorization"));
  if (!token || isPublicAnonKeyToken(token, deps.supabaseAnonKey)) {
    return jsonResponse({ error: "unauthorized" }, 401, corsHeaders);
  }

  let actorUserId: string;
  try {
    const auth = await deps.authenticateUser(token);
    if (!auth?.userId) {
      return jsonResponse({ error: "unauthorized" }, 401, corsHeaders);
    }
    actorUserId = auth.userId;
  } catch {
    return jsonResponse({ error: "unauthorized" }, 401, corsHeaders);
  }

  // 2. Bounded body read (64 KiB cap enforced on actual stream bytes).
  const bodyRead = await readBoundedRequestText(req, MAX_BODY_BYTES);
  if (bodyRead.ok === false) {
    return jsonResponse(
      { error: bodyRead.reason === "too_large" ? "payload_too_large" : "invalid_json" },
      bodyRead.reason === "too_large" ? 413 : 400,
      corsHeaders,
    );
  }

  let rawBody: Record<string, unknown>;
  try {
    const parsed = JSON.parse(bodyRead.text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ error: "invalid_json" }, 400, corsHeaders);
    }
    rawBody = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400, corsHeaders);
  }

  // 2b. Fail closed against caller-supplied provider URL overrides or unapproved provider selection.
  for (const forbiddenKey of FORBIDDEN_CUSTOM_ENDPOINT_KEYS) {
    if (rawBody[forbiddenKey] !== undefined && rawBody[forbiddenKey] !== null) {
      return jsonResponse({ error: "custom_base_url_not_allowed" }, 400, corsHeaders);
    }
  }
  if (Array.isArray(rawBody.pages)) {
    for (const rawPage of rawBody.pages) {
      if (rawPage && typeof rawPage === "object" && !Array.isArray(rawPage)) {
        const pageObj = rawPage as Record<string, unknown>;
        for (const forbiddenKey of FORBIDDEN_CUSTOM_ENDPOINT_KEYS) {
          if (pageObj[forbiddenKey] !== undefined && pageObj[forbiddenKey] !== null) {
            return jsonResponse({ error: "custom_base_url_not_allowed" }, 400, corsHeaders);
          }
        }
      }
    }
  }
  if (rawBody.provider !== undefined && rawBody.provider !== null) {
    if (
      typeof rawBody.provider !== "string" ||
      (rawBody.provider.trim() !== "" &&
        !ALLOWED_REQUEST_PROVIDERS.has(rawBody.provider.trim().toLowerCase()))
    ) {
      return jsonResponse({ error: "provider_not_allowed" }, 400, corsHeaders);
    }
  }

  // 3. Validate trigger, storyId, and optional idempotencyKey.
  const trigger = typeof rawBody.trigger === "string" ? rawBody.trigger : "";
  if (!ALLOWED_TRIGGERS.has(trigger)) {
    return jsonResponse(
      {
        error: "trigger_required",
        message: "Illustrations require an explicit generation trigger.",
      },
      403,
      corsHeaders,
    );
  }

  const storyId = rawBody.storyId;
  if (!isSafeResourceId(storyId, 64)) {
    return jsonResponse({ error: "invalid_story_id" }, 400, corsHeaders);
  }

  let idempotencyKey: string | null = null;
  if (rawBody.idempotencyKey !== undefined && rawBody.idempotencyKey !== null) {
    if (
      typeof rawBody.idempotencyKey !== "string" ||
      !SAFE_IDEMPOTENCY_KEY_RE.test(rawBody.idempotencyKey)
    ) {
      return jsonResponse({ error: "invalid_idempotency_key" }, 400, corsHeaders);
    }
    idempotencyKey = rawBody.idempotencyKey;
  }

  const triggerSource =
    typeof rawBody.triggerSource === "string"
      ? sanitizeBoundedText(rawBody.triggerSource, 64)
      : null;
  const mode = typeof rawBody.mode === "string" ? rawBody.mode : undefined;

  // 4. Fail-closed rate limit check (never bypassed by prior batch state).
  const rl = await deps.checkRateLimits(
    `user:${actorUserId}`,
    "illustrate-story",
    ILLUSTRATION_RATE_LIMITS,
  );
  if (!rl.allowed) {
    return rateLimitResponse(rl, corsHeaders);
  }

  const admin = deps.getAdminClient();

  // 5. Stage A-compatible privileged role check (`admin` | `owner`, excludes `super_admin`).
  const isAdmin = await queryUserIsAdminOrOwner(admin, actorUserId);
  if (mode === "admin_recovery" && !isAdmin) {
    return jsonResponse({ error: "admin_required" }, 403, corsHeaders);
  }

  // 6. Strict story lookup & ownership enforcement.
  const { data: storyRow, error: storyErr } = await admin
    .from("ai_story_history")
    .select("id, user_id, child_id, pages, style, title, character_visual_hash")
    .eq("id", storyId)
    .maybeSingle();

  if (storyErr) {
    return jsonResponse({ error: "story_lookup_failed" }, 503, corsHeaders);
  }
  if (!storyRow) {
    return jsonResponse({ error: "story_not_found" }, 404, corsHeaders);
  }
  if (!isAdmin && storyRow.user_id !== actorUserId) {
    return jsonResponse({ error: "story_forbidden" }, 403, corsHeaders);
  }

  const ownerUserId: string =
    typeof storyRow.user_id === "string" && isSafeResourceId(storyRow.user_id, 64)
      ? storyRow.user_id
      : actorUserId;

  // 7. Resolve & strictly validate pages, style, and characterProfile.
  let rawPages: unknown = rawBody.pages;
  let characterProfile: CharacterProfileInput | null =
    rawBody.characterProfile && typeof rawBody.characterProfile === "object"
      ? (rawBody.characterProfile as CharacterProfileInput)
      : null;

  if (mode === "admin_recovery" && (!Array.isArray(rawPages) || rawPages.length === 0)) {
    rawPages = Array.isArray(storyRow.pages) ? storyRow.pages : [];
  }

  if (!characterProfile && storyRow.child_id && isSafeResourceId(storyRow.child_id, 64)) {
    // Strictly scope child_profiles lookup to the story's verified ownerUserId.
    const { data: childRow } = await admin
      .from("child_profiles")
      .select("name, age, gender, hair_color, hair_style, eye_color, skin_tone, favorite_color")
      .eq("id", storyRow.child_id)
      .eq("user_id", ownerUserId)
      .maybeSingle();
    if (childRow) {
      characterProfile = {
        name: childRow.name,
        age: childRow.age,
        gender: childRow.gender,
        hairColor: childRow.hair_color,
        hairStyle: childRow.hair_style,
        eyeColor: childRow.eye_color,
        skinTone: childRow.skin_tone,
        favoriteColor: childRow.favorite_color,
      };
    }
  }

  if (!Array.isArray(rawPages) || rawPages.length === 0 || rawPages.length > MAX_PAGES_PER_REQUEST) {
    return jsonResponse({ error: "invalid_pages" }, 400, corsHeaders);
  }

  const seenIndices = new Set<number>();
  const validatedPages: Array<{
    index: number;
    illustrationPrompt: string;
    emotionTag: string;
  }> = [];

  for (const rawPage of rawPages) {
    if (!rawPage || typeof rawPage !== "object") {
      return jsonResponse({ error: "invalid_pages" }, 400, corsHeaders);
    }
    const p = rawPage as IllustrationPageInput;
    if (
      typeof p.index !== "number" ||
      !Number.isInteger(p.index) ||
      p.index < 1 ||
      p.index > MAX_PAGE_INDEX ||
      seenIndices.has(p.index)
    ) {
      return jsonResponse({ error: "invalid_page_index" }, 400, corsHeaders);
    }
    seenIndices.add(p.index);

    const promptText = sanitizeBoundedText(
      typeof p.illustrationPrompt === "string" && p.illustrationPrompt.trim().length > 0
        ? p.illustrationPrompt
        : typeof p.text === "string"
          ? p.text
          : "",
      2000,
    );
    const emotionTag = sanitizeBoundedText(
      typeof p.emotionTag === "string" ? p.emotionTag : "warm",
      64,
    );
    validatedPages.push({
      index: p.index,
      illustrationPrompt: promptText,
      emotionTag: emotionTag || "warm",
    });
  }

  const style = sanitizeBoundedText(
    typeof rawBody.style === "string" && rawBody.style.trim().length > 0
      ? rawBody.style
      : typeof storyRow.style === "string" && storyRow.style.trim().length > 0
        ? storyRow.style
        : DEFAULT_STYLE,
    400,
  ) || DEFAULT_STYLE;

  const characterVisualHash = sanitizeBoundedText(
    typeof rawBody.characterVisualHash === "string" && rawBody.characterVisualHash.trim().length > 0
      ? rawBody.characterVisualHash
      : typeof storyRow.character_visual_hash === "string" && storyRow.character_visual_hash.trim().length > 0
        ? storyRow.character_visual_hash
        : String(stableSeed(JSON.stringify(characterProfile ?? storyId))),
    64,
  );

  // 8. Child-safety & moderation check BEFORE spending credits or calling providers.
  const safetySegments: string[] = [
    style,
    describeCharacter(characterProfile),
    ...validatedPages.map((p) => `${p.illustrationPrompt} ${p.emotionTag}`),
  ];

  const deterministicSafety = checkIllustrationSafetyInput(safetySegments);
  if (!deterministicSafety.allowed) {
    return jsonResponse(
      {
        error: "content_rejected",
        categories: deterministicSafety.categories,
        message: "The submitted illustration prompt was rejected by our child-safety filter.",
      },
      422,
      corsHeaders,
    );
  }

  if (deps.moderateText) {
    try {
      const mod = await deps.moderateText(safetySegments.join("\n").slice(0, 6000), {
        childAge: characterProfile?.age,
      });
      if (mod?.outcome === "unavailable") {
        return jsonResponse(
          { error: "moderation_unavailable" },
          503,
          corsHeaders,
        );
      }
      if (
        !mod ||
        mod.outcome === "rejected" ||
        !mod.allowed ||
        mod.severity === "high" ||
        mod.severity === "critical"
      ) {
        return jsonResponse(
          {
            error: "content_rejected",
            categories: mod?.categories ?? [],
            message: "The submitted illustration prompt was rejected by our child-safety filter.",
          },
          422,
          corsHeaders,
        );
      }
    } catch {
      // Fail closed whenever mandatory moderation throws.
      return jsonResponse(
        { error: "moderation_unavailable" },
        503,
        corsHeaders,
      );
    }
  }

  // 9. Idempotency check BEFORE credit debiting or generation.
  //    Aligned with `public.illustration_job_cache` schema (`cache_key` PK,
  //    `page_signature`, `result`, `expires_at`).
  const pageSignature = validatedPages
    .map((p) => p.index)
    .sort((a, b) => a - b)
    .join(",");
  const cacheKey = idempotencyKey
    ? `${ownerUserId}:${storyId}:${idempotencyKey}:${pageSignature}`
    : null;

  if (cacheKey) {
    const cacheQuery = admin
      .from("illustration_job_cache")
      .select("result")
      .eq("cache_key", cacheKey)
      .eq("user_id", ownerUserId);
    const cacheRes =
      typeof cacheQuery.gt === "function"
        ? await cacheQuery.gt("expires_at", new Date().toISOString()).maybeSingle()
        : await cacheQuery.maybeSingle();
    const cachedResult = cacheRes?.data?.result;
    if (cachedResult && typeof cachedResult === "object") {
      const cachedObj = cachedResult as Record<string, unknown>;
      const cachedIllustrations = Array.isArray(cachedObj.illustrations)
        ? (cachedObj.illustrations as Array<Record<string, unknown>>)
        : null;
      if (cachedIllustrations) {
        const resolvedCached = await Promise.all(
          cachedIllustrations.map(async (item) => {
            if (item?.status !== "ready") {
              return { ok: true, item };
            }
            const storedRef =
              typeof item.storagePath === "string" && item.storagePath.length > 0
                ? item.storagePath
                : typeof item.imageUrl === "string"
                  ? item.imageUrl
                  : "";
            const delivery = await resolveStoredIllustrationUrl(
              admin.storage,
              storedRef,
              ownerUserId,
              { storyId, supabaseUrl: deps.supabaseUrl },
            );
            if (!delivery.ok || !delivery.url) {
              return { ok: false, item };
            }
            return {
              ok: true,
              item: { ...item, imageUrl: delivery.url },
            };
          }),
        );
        if (resolvedCached.some((r) => !r.ok)) {
          return jsonResponse(
            { error: "illustration_url_resolution_failed" },
            503,
            corsHeaders,
          );
        }
        return jsonResponse(
          {
            ...cachedObj,
            illustrations: resolvedCached.map((r) => r.item),
            idempotent: true,
          },
          200,
          corsHeaders,
        );
      }
      return jsonResponse(
        { ...cachedObj, idempotent: true },
        200,
        corsHeaders,
      );
    }
  }

  // 10. Check existing ready illustrations strictly scoped to (story_id, ownerUserId).
  const { data: existingRows, error: existingErr } = await admin
    .from("generated_illustrations")
    .select("page_index, image_url, status")
    .eq("story_id", storyId)
    .eq("user_id", ownerUserId);

  if (existingErr) {
    return jsonResponse({ error: "illustration_lookup_failed" }, 503, corsHeaders);
  }

  const readyMap = new Map<number, string>();
  for (const row of existingRows ?? []) {
    if (
      row.status === "ready" &&
      typeof row.image_url === "string" &&
      row.image_url.length > 0 &&
      typeof row.page_index === "number"
    ) {
      readyMap.set(row.page_index, row.image_url);
    }
  }

  const missingPages = validatedPages.filter((p) => !readyMap.has(p.index));
  if (missingPages.length === 0) {
    const resolved = await Promise.all(
      validatedPages.map(async (p) => ({
        index: p.index,
        delivery: await resolveStoredIllustrationUrl(
          admin.storage,
          readyMap.get(p.index)!,
          ownerUserId,
          { storyId, supabaseUrl: deps.supabaseUrl },
        ),
      })),
    );
    if (resolved.some((r) => !r.delivery.ok || !r.delivery.url)) {
      return jsonResponse(
        { error: "illustration_url_resolution_failed" },
        503,
        corsHeaders,
      );
    }
    const reused: IllustrationResultItem[] = resolved.map((r) => ({
      index: r.index,
      imageUrl: r.delivery.url!,
      status: "ready",
    }));
    return jsonResponse(
      { storyId, illustrations: reused, reused: true, source: "db_reuse" },
      200,
      corsHeaders,
    );
  }

  // 11. Acquire intra-isolate concurrency lock per (ownerUserId, storyId).
  const lockKey = `${ownerUserId}:${storyId}`;
  if (inFlightStoryLocks.has(lockKey)) {
    return jsonResponse(
      { error: "generation_in_progress" },
      409,
      corsHeaders,
    );
  }
  inFlightStoryLocks.add(lockKey);

  let creditsCharged = false;
  let usingByok = false;

  try {
    // 12. Credit / BYOK gate.
    if (!isAdmin) {
      // Production RPC: consume_illustration_credits(_user_id, _amount)
      // RETURNS JSONB { success, balance, reason? }. Every success is a real
      // debit (no per-story recovery mode without the ledger migration).
      const { data: debitRaw, error: debitError } = await admin.rpc(
        "consume_illustration_credits",
        {
          _user_id: ownerUserId,
          _amount: ILLUSTRATION_CREDIT_COST,
        },
      );
      const debitRows =
        debitRaw && typeof debitRaw === "object" && !Array.isArray(debitRaw)
          ? { ...(debitRaw as Record<string, unknown>), charged: (debitRaw as { success?: unknown }).success === true }
          : debitRaw;
      if (debitError) {
        return jsonResponse(
          { error: "credit_service_unavailable" },
          503,
          corsHeaders,
        );
      }

      const debit = (Array.isArray(debitRows) ? debitRows[0] : debitRows) as {
        success?: boolean;
        balance?: number;
        charged?: boolean;
      } | null;

      if (debit?.success === true) {
        creditsCharged = debit.charged === true;
        await logLifecycle(admin, {
          event: "credit",
          storyId,
          userId: ownerUserId,
          idempotencyKey,
          status: creditsCharged ? "charged" : "recovery_no_charge",
          source: triggerSource,
          details: { amount: creditsCharged ? ILLUSTRATION_CREDIT_COST : 0 },
        });
      } else {
        const byokOk = await deps.hasValidImageByok(ownerUserId);
        if (!byokOk) {
          return jsonResponse(
            {
              error: "illustration_credits_exhausted",
              reason: "insufficient_credits",
              balance: debit?.balance ?? 0,
              cost: ILLUSTRATION_CREDIT_COST,
              message:
                "You don't have enough illustration credits. Upgrade your plan or add a personal image API key.",
            },
            402,
            corsHeaders,
          );
        }
        usingByok = true;
        await logLifecycle(admin, {
          event: "credit",
          storyId,
          userId: ownerUserId,
          idempotencyKey,
          status: "byok",
          source: triggerSource,
          details: { amount: 0 },
        });
      }
    } else {
      await logLifecycle(admin, {
        event: "credit",
        storyId,
        userId: ownerUserId,
        idempotencyKey,
        status: "admin_bypass",
        source: triggerSource,
        details: { amount: 0, actorUserId },
      });
    }

    // 13. Load user's BYOK image keys ONLY when the authenticated actor IS the
    //     story owner. Cross-user admin/owner recovery must use authorized
    //     platform credentials only and never bill a customer's external BYOK key.
    const userImageKeys =
      actorUserId === ownerUserId
        ? await deps.loadUserImageKeys(ownerUserId)
        : [];
    if (usingByok && userImageKeys.length === 0) {
      return jsonResponse(
        {
          error: "illustration_credits_exhausted",
          reason: "byok_key_unavailable",
          message: "No usable personal image API key was found for your account.",
        },
        402,
        corsHeaders,
      );
    }

    // 14. Generate missing pages with strict SSRF, timeout, byte-cap & magic-byte validation.
    const fetchImpl = deps.fetchImpl ?? fetch;
    const timeoutMs = deps.providerTimeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
    const characterLock = describeCharacter(characterProfile);

    const generated = await Promise.all(
      missingPages.map(async (page) => {
        const palette = colorPaletteFor(page.emotionTag);
        const prompt =
          `${style}, consistent picture-book series, same main child in every image. ` +
          `${characterLock} Scene: ${page.illustrationPrompt}. ` +
          `Color palette: ${palette}. Emotion: ${page.emotionTag}. ` +
          `Do not redesign the child, outfit, hair, skin tone, age, proportions, or signature item. ` +
          `Child-safe, no text in image, gentle composition, full scene, no logos, no watermark.`;

        const gen = await generatePageImage(
          fetchImpl,
          prompt,
          userImageKeys,
          usingByok,
          deps.lovableApiKey,
          timeoutMs,
          {
            lovableGatewayUrl: deps.lovableGatewayUrl,
            resolveDns: deps.resolveDns,
          },
        );

        await logLifecycle(admin, {
          event: "provider_response",
          storyId,
          userId: ownerUserId,
          idempotencyKey,
          pageIndex: page.index,
          status: gen.ok ? "success" : "failed",
          source: triggerSource,
          details: { provider: gen.provider, model: gen.model, httpStatus: gen.ok ? 200 : gen.status },
          error: gen.ok ? null : gen.code,
        });

        if (!gen.ok || !gen.bytes || !gen.mime || !gen.ext) {
          await persistIllustration(
            admin,
            storyId,
            ownerUserId,
            page,
            prompt,
            null,
            "failed",
            characterVisualHash,
            style,
          );
          const failedItem: IllustrationResultItem = {
            index: page.index,
            imageUrl: null,
            status: "failed",
            error: "provider_unavailable",
          };
          return { responseItem: failedItem, cacheItem: failedItem };
        }

        const storagePath = `${ownerUserId}/${storyId}/page-${page.index}.${gen.ext}`;
        const { error: upErr } = await admin.storage
          .from("story-images")
          .upload(storagePath, gen.bytes, {
            contentType: gen.mime,
            upsert: true,
          });
        if (upErr) {
          await persistIllustration(
            admin,
            storyId,
            ownerUserId,
            page,
            prompt,
            null,
            "failed",
            characterVisualHash,
            style,
          );
          const failedItem: IllustrationResultItem = {
            index: page.index,
            imageUrl: null,
            status: "failed",
            error: "upload_failed",
          };
          return { responseItem: failedItem, cacheItem: failedItem };
        }

        const delivery = await resolveStorageDeliveryUrl(
          admin.storage,
          "story-images",
          storagePath,
          { expectedOwnerId: ownerUserId },
        );
        if (!delivery.ok || !delivery.url) {
          await persistIllustration(
            admin,
            storyId,
            ownerUserId,
            page,
            prompt,
            null,
            "failed",
            characterVisualHash,
            style,
          );
          const failedItem: IllustrationResultItem = {
            index: page.index,
            imageUrl: null,
            status: "failed",
            error: "url_resolution_failed",
          };
          return { responseItem: failedItem, cacheItem: failedItem };
        }
        const url = delivery.url;
        // Persist canonical relative path when bucket is private (so signed URLs
        // don't expire inside DB rows), or public URL while bucket is still public.
        const persistedRef = delivery.bucketPublic === false ? storagePath : url;
        const persisted = await persistIllustration(
          admin,
          storyId,
          ownerUserId,
          page,
          prompt,
          persistedRef,
          "ready",
          characterVisualHash,
          style,
        );
        if (!persisted.ok) {
          const failedItem: IllustrationResultItem = {
            index: page.index,
            imageUrl: null,
            status: "failed",
            error: "persistence_failed",
          };
          return { responseItem: failedItem, cacheItem: failedItem };
        }

        const responseItem: IllustrationResultItem = {
          index: page.index,
          imageUrl: url,
          status: "ready",
          provider: gen.provider,
          storagePath,
        };
        const cacheItem: IllustrationResultItem = {
          index: page.index,
          imageUrl: persistedRef,
          status: "ready",
          provider: gen.provider,
          storagePath,
        };
        return { responseItem, cacheItem };
      }),
    );

    // 15. Refund atomically via ledger-aware RPC if credits were charged and
    //     zero new pages succeeded. Never silently mask refund failures as
    //     success and never expose internal billing details to callers.
    const generatedResponseItems = generated.map((g) => g.responseItem);
    const generatedCacheItems = generated.map((g) => g.cacheItem);
    const anySucceeded = generatedResponseItems.some((g) => g.status === "ready");
    if (creditsCharged && !anySucceeded) {
      // Clear flag before refunding so the outer catch block cannot double-refund.
      creditsCharged = false;
      const refundRes = await attemptBatchCreditRefund(admin, {
        userId: ownerUserId,
        storyId,
        amount: ILLUSTRATION_CREDIT_COST,
        idempotencyKey,
        source: triggerSource,
      });
      if (!refundRes.ok) {
        return jsonResponse(
          { error: "illustration_generation_failed" },
          500,
          corsHeaders,
        );
      }
    }

    // Resolve all reused DB illustrations into authorized delivery URLs so
    // private-bucket relative paths or expired signed URLs are never returned raw.
    const resolvedReused = await Promise.all(
      Array.from(readyMap.entries()).map(async ([index, storedRef]) => {
        const delivery = await resolveStoredIllustrationUrl(
          admin.storage,
          storedRef,
          ownerUserId,
          { storyId, supabaseUrl: deps.supabaseUrl },
        );
        if (!delivery.ok || !delivery.url) {
          const failedItem: IllustrationResultItem = {
            index,
            imageUrl: null,
            status: "failed",
            error: "url_resolution_failed",
          };
          return { ok: false, responseItem: failedItem, cacheItem: failedItem };
        }
        const cacheRef =
          delivery.bucketPublic === false && delivery.storagePath
            ? delivery.storagePath
            : delivery.url;
        const responseItem: IllustrationResultItem = {
          index,
          imageUrl: delivery.url,
          status: "ready",
        };
        const cacheItem: IllustrationResultItem = {
          index,
          imageUrl: cacheRef,
          status: "ready",
          ...(delivery.storagePath ? { storagePath: delivery.storagePath } : {}),
        };
        return { ok: true, responseItem, cacheItem };
      }),
    );

    const reusedResponseItems = resolvedReused.map((r) => r.responseItem);
    const reusedCacheItems = resolvedReused.map((r) => r.cacheItem);
    const reusedHadResolutionFailure = resolvedReused.some((r) => !r.ok);

    const payload = {
      storyId,
      illustrations: [...reusedResponseItems, ...generatedResponseItems].sort(
        (a, b) => a.index - b.index,
      ),
    };

    if (cacheKey && idempotencyKey && anySucceeded && !reusedHadResolutionFailure) {
      try {
        const cachePayload = {
          storyId,
          illustrations: [...reusedCacheItems, ...generatedCacheItems].sort(
            (a, b) => a.index - b.index,
          ),
        };
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        await admin.from("illustration_job_cache").upsert(
          {
            cache_key: cacheKey,
            user_id: ownerUserId,
            story_id: storyId,
            idempotency_key: idempotencyKey,
            page_signature: pageSignature,
            result: cachePayload,
            expires_at: expiresAt,
          },
          { onConflict: "cache_key" },
        );
      } catch {
        /* non-blocking cache write */
      }
    }

    return jsonResponse(payload, 200, corsHeaders);
  } catch {
    if (creditsCharged) {
      creditsCharged = false;
      await attemptBatchCreditRefund(admin, {
        userId: ownerUserId,
        storyId,
        amount: ILLUSTRATION_CREDIT_COST,
        idempotencyKey,
        source: triggerSource,
      });
    }
    return jsonResponse(
      { error: "illustration_generation_failed" },
      500,
      corsHeaders,
    );
  } finally {
    inFlightStoryLocks.delete(lockKey);
  }
}
