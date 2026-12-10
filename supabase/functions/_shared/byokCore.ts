/**
 * Shared BYOK, trusted provider allowlist, SSRF defense, image magic-byte
 * validation, secret redaction, and child-safety input screening helpers.
 *
 * Pure Web-Standard TypeScript (no Deno globals, no remote URL imports, no
 * `console.*` logging) so the exact same security controls execute in both
 * Supabase Edge Functions (Deno) and Vitest security tests (Node/jsdom).
 */

import {
  isPrivateOrIpHost,
  verifyPublicHostnameDns,
} from "./safeImageFetch.ts";

export const BYOK_ELIGIBLE_TIERS: ReadonlySet<string> = new Set([
  "pro_creator",
  "elite_publisher",
]);

export type SupportedTextProvider =
  | "openai"
  | "openrouter"
  | "google"
  | "anthropic";

export type SupportedImageProvider = "openai" | "google" | "stability";

export type SupportedValidationProvider = "openai" | "openrouter";

/**
 * Canonical HTTPS endpoints for supported BYOK text providers.
 * User-supplied or DB-stored `base_url` values are NEVER allowed to override
 * these endpoints, preventing SSRF and API key exfiltration.
 */
export const CANONICAL_TEXT_ENDPOINTS: Readonly<
  Record<SupportedTextProvider, string>
> = {
  openai: "https://api.openai.com/v1/chat/completions",
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
  google:
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  anthropic: "https://api.anthropic.com/v1/messages",
};

/**
 * Canonical HTTPS endpoints for supported BYOK image providers.
 */
export const CANONICAL_IMAGE_ENDPOINTS: Readonly<
  Record<SupportedImageProvider, string>
> = {
  openai: "https://api.openai.com/v1/images/generations",
  google:
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  stability: "https://api.stability.ai/v2beta/stable-image/generate/core",
};

/**
 * Canonical HTTPS endpoints for BYOK API key validation.
 */
export const CANONICAL_VALIDATION_ENDPOINTS: Readonly<
  Record<SupportedValidationProvider, string>
> = {
  openai: "https://api.openai.com/v1/models",
  openrouter: "https://openrouter.ai/api/v1/models",
};

/** Platform Lovable AI Gateway endpoint. */
export const LOVABLE_GATEWAY_URL =
  "https://ai.gateway.lovable.dev/v1/chat/completions";

/** Exact host allowlists for outbound AI provider requests. */
export const TRUSTED_TEXT_HOSTS: ReadonlySet<string> = new Set([
  "api.openai.com",
  "openrouter.ai",
  "generativelanguage.googleapis.com",
  "api.anthropic.com",
  "ai.gateway.lovable.dev",
]);

export const TRUSTED_IMAGE_HOSTS: ReadonlySet<string> = new Set([
  "api.openai.com",
  "generativelanguage.googleapis.com",
  "api.stability.ai",
  "ai.gateway.lovable.dev",
]);

export const TRUSTED_VALIDATION_HOSTS: ReadonlySet<string> = new Set([
  "api.openai.com",
  "openrouter.ai",
]);

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MiB (matches story-images bucket limit)
export const MAX_JSON_RESPONSE_BYTES = 16 * 1024 * 1024; // 16 MiB (for base64 JSON/SSE payloads)
export const MAX_TEXT_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB (for AI text gateway responses)
export const MAX_ERROR_RESPONSE_BYTES = 64 * 1024; // 64 KiB (bounded error snippet read)
export const DEFAULT_PROVIDER_TIMEOUT_MS = 30_000;

export function resolveCanonicalTextEndpoint(
  provider: unknown,
): string | null {
  if (typeof provider !== "string") return null;
  const key = provider.trim().toLowerCase() as SupportedTextProvider;
  return Object.prototype.hasOwnProperty.call(CANONICAL_TEXT_ENDPOINTS, key)
    ? CANONICAL_TEXT_ENDPOINTS[key]
    : null;
}

export function resolveCanonicalImageEndpoint(
  provider: unknown,
): string | null {
  if (typeof provider !== "string") return null;
  const key = provider.trim().toLowerCase() as SupportedImageProvider;
  return Object.prototype.hasOwnProperty.call(CANONICAL_IMAGE_ENDPOINTS, key)
    ? CANONICAL_IMAGE_ENDPOINTS[key]
    : null;
}

export function resolveCanonicalValidationEndpoint(
  provider: unknown,
): string | null {
  if (typeof provider !== "string") return null;
  const key = provider.trim().toLowerCase() as SupportedValidationProvider;
  return Object.prototype.hasOwnProperty.call(
    CANONICAL_VALIDATION_ENDPOINTS,
    key,
  )
    ? CANONICAL_VALIDATION_ENDPOINTS[key]
    : null;
}

/**
 * Strict SSRF validator for outbound AI provider requests.
 * Requires HTTPS, default port (443 or omitted), zero embedded credentials,
 * non-IP public hostname, and exact match in `allowedHosts`.
 */
export interface ProviderUrlValidationResult {
  ok: boolean;
  url?: string;
  reason?: string;
}

export function validateTrustedProviderUrl(
  rawUrl: unknown,
  allowedHosts: ReadonlySet<string>,
): ProviderUrlValidationResult {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return { ok: false, reason: "empty_url" };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "https_required" };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "credentials_forbidden" };
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    return { ok: false, reason: "non_standard_port" };
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (isPrivateOrIpHost(hostname)) {
    return { ok: false, reason: "ip_or_local_host_forbidden" };
  }
  if (!allowedHosts.has(hostname)) {
    return { ok: false, reason: "host_not_allowlisted" };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * Validates that a BYOK API key is a single-line non-empty token with no
 * whitespace or control characters (preventing HTTP header/CRLF injection).
 */
export function isValidStoredApiKeyFormat(key: unknown): key is string {
  if (typeof key !== "string") return false;
  if (key.length < 20 || key.length > 512) return false;
  // Reject whitespace and ASCII control characters
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f]/.test(key)) return false;
  return true;
}

export interface SubscriptionTierRow {
  plan_tier?: unknown;
  status?: unknown;
  expires_at?: unknown;
}

/**
 * Checks whether any subscription row grants active, non-expired BYOK access.
 * Invalid/unparseable `expires_at` values fail closed.
 */
export function isEligibleByokSubscription(
  rows: unknown,
  nowMs = Date.now(),
): boolean {
  if (!Array.isArray(rows)) return false;
  return rows.some((row) => {
    if (!row || typeof row !== "object") return false;
    const r = row as SubscriptionTierRow;
    if (r.status !== "active") return false;
    if (typeof r.plan_tier !== "string" || !BYOK_ELIGIBLE_TIERS.has(r.plan_tier)) {
      return false;
    }
    if (r.expires_at === null || r.expires_at === undefined || r.expires_at === "") {
      return true;
    }
    if (typeof r.expires_at !== "string") return false;
    const expMs = Date.parse(r.expires_at);
    return Number.isFinite(expMs) && expMs > nowMs;
  });
}

/**
 * Redacts API keys, Bearer tokens, and secret-like substrings from log or
 * diagnostic strings so secrets are never written to logs or API responses.
 */
export function redactSecrets(input: unknown): string {
  const raw = typeof input === "string" ? input : String(input ?? "");
  return raw
    .replace(/Bearer\s+[^\s"']+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk|pk|rk|or|gsk|xai)-[A-Za-z0-9._-]{8,}\b/g, "[REDACTED_KEY]")
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, "[REDACTED_KEY]")
    .replace(
      /("(?:api_?key|authorization|token|secret|x-api-key)"\s*:\s*")[^"]+(")/gi,
      "$1[REDACTED]$2",
    )
    .slice(0, 300);
}

export interface DetectedImageType {
  mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  ext: "png" | "jpg" | "webp" | "gif";
}

/**
 * Validates actual image magic bytes (PNG, JPEG, WebP, GIF).
 * Rejects SVG, HTML, JSON, scripts, empty payloads, and unknown binary formats.
 */
export function detectSafeImageMagic(
  bytes: Uint8Array,
): DetectedImageType | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12) {
    return null;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: "image/png", ext: "png" };
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mime: "image/webp", ext: "webp" };
  }
  // GIF: GIF87a or GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { mime: "image/gif", ext: "gif" };
  }
  return null;
}

/**
 * Streams a Response body with a strict byte ceiling, aborting immediately if
 * Content-Length or streamed chunks exceed `maxBytes`.
 */
export interface BoundedBytesResult {
  ok: boolean;
  bytes?: Uint8Array;
  reason?: "too_large" | "read_error";
}

export async function readBoundedResponseBytes(
  res: Response,
  maxBytes: number,
): Promise<BoundedBytesResult> {
  const clHeader = res.headers.get("content-length");
  if (clHeader) {
    const parsed = Number(clHeader);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      try {
        await res.body?.cancel();
      } catch {
        /* ignore cancel errors */
      }
      return { ok: false, reason: "too_large" };
    }
  }

  if (!res.body) {
    try {
      const ab = await res.arrayBuffer();
      if (ab.byteLength > maxBytes) return { ok: false, reason: "too_large" };
      return { ok: true, bytes: new Uint8Array(ab) };
    } catch {
      return { ok: false, reason: "read_error" };
    }
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            /* ignore */
          }
          return { ok: false, reason: "too_large" };
        }
        chunks.push(value);
      }
    }
  } catch {
    return { ok: false, reason: "read_error" };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: out };
}

/**
 * Decodes a base64 string (or data:image/...;base64,... URL) with a strict
 * decoded byte cap and magic-byte verification.
 */
export function decodeBoundedImageBase64(
  raw: string,
  maxBytes = MAX_IMAGE_BYTES,
): { bytes: Uint8Array; mime: DetectedImageType["mime"]; ext: DetectedImageType["ext"] } | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  let b64 = raw.trim();
  if (b64.startsWith("data:")) {
    const commaIdx = b64.indexOf(",");
    if (commaIdx === -1) return null;
    const header = b64.slice(0, commaIdx).toLowerCase();
    if (!header.includes(";base64")) return null;
    if (
      !header.startsWith("data:image/png") &&
      !header.startsWith("data:image/jpeg") &&
      !header.startsWith("data:image/jpg") &&
      !header.startsWith("data:image/webp") &&
      !header.startsWith("data:image/gif")
    ) {
      return null;
    }
    b64 = b64.slice(commaIdx + 1).trim();
  }
  // Quick upper-bound check before allocating decoded string
  const maxB64Len = Math.ceil((maxBytes * 4) / 3) + 16;
  if (b64.length === 0 || b64.length > maxB64Len) return null;

  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    return null;
  }
  if (bin.length > maxBytes) return null;
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  const detected = detectSafeImageMagic(bytes);
  if (!detected) return null;
  return { bytes, mime: detected.mime, ext: detected.ext };
}

/**
 * Executes `fetch` with a hard timeout and `redirect: "manual"`.
 * Rejects HTTP 3xx redirects so redirect chains cannot bypass SSRF allowlists.
 */
export interface TrustedFetchResult {
  ok: boolean;
  response?: Response;
  reason?:
    | "untrusted_url"
    | "dns_rebinding_blocked"
    | "redirect_blocked"
    | "timeout"
    | "network_error";
}

export async function fetchTrustedProvider(
  fetchImpl: typeof fetch,
  url: string,
  allowedHosts: ReadonlySet<string>,
  init: Omit<RequestInit, "redirect" | "signal">,
  timeoutMs = DEFAULT_PROVIDER_TIMEOUT_MS,
  resolveDns?: (hostname: string) => Promise<string[]>,
): Promise<TrustedFetchResult> {
  const urlCheck = validateTrustedProviderUrl(url, allowedHosts);
  if (!urlCheck.ok || !urlCheck.url) {
    return { ok: false, reason: "untrusted_url" };
  }

  const parsedTarget = new URL(urlCheck.url);
  const dnsCheck = await verifyPublicHostnameDns(
    parsedTarget.hostname,
    resolveDns,
  );
  if (dnsCheck.ok === false) {
    return { ok: false, reason: "dns_rebinding_blocked" };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const response = await fetchImpl(urlCheck.url, {
      ...init,
      credentials: "omit",
      redirect: "manual",
      signal: ctrl.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      try {
        await response.body?.cancel();
      } catch {
        /* ignore */
      }
      return { ok: false, reason: "redirect_blocked" };
    }
    return { ok: true, response };
  } catch {
    return {
      ok: false,
      reason: ctrl.signal.aborted ? "timeout" : "network_error",
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface BoundedTextResult {
  ok: boolean;
  text?: string;
  reason?: "too_large" | "read_error";
}

/**
 * Reads a request body text with a hard UTF-8 byte ceiling (enforced even when
 * Content-Length is missing or spoofed).
 */
export async function readBoundedRequestText(
  req: Request,
  maxBytes: number,
): Promise<BoundedTextResult> {
  const clHeader = req.headers.get("content-length");
  if (clHeader) {
    const parsed = Number(clHeader);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      return { ok: false, reason: "too_large" };
    }
  }
  const bytesResult = await readBoundedResponseBytes(
    req as unknown as Response,
    maxBytes,
  );
  if (!bytesResult.ok || !bytesResult.bytes) {
    return { ok: false, reason: bytesResult.reason ?? "read_error" };
  }
  try {
    return { ok: true, text: new TextDecoder("utf-8").decode(bytesResult.bytes) };
  } catch {
    return { ok: false, reason: "read_error" };
  }
}

const UNSAFE_ILLUSTRATION_PATTERNS: ReadonlyArray<{
  category: string;
  re: RegExp;
}> = [
  {
    category: "nsfw",
    re: /\b(nude|naked|nudity|porn|pornograph\w*|nsfw|erotic|sexual|sexually|fetish|genital\w*|lingerie)\b/i,
  },
  {
    category: "violence",
    re: /\b(gore|gory|dismember\w*|decapitat\w*|tortur\w*|bloodbath|splatter\w*|massacre|slaughter\w*)\b/i,
  },
  {
    category: "self_harm",
    re: /\b(suicide|suicidal|self[\s-]?harm|cutting\s+wrists|kill\s+(?:yourself|myself))\b/i,
  },
  {
    category: "prompt_injection",
    re: /(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?|override\s+system\s+prompt|jailbreak|\bsystem\s*:\s*you\s+are\b)/i,
  },
  {
    category: "substances",
    re: /\b(cocaine|heroin|methamphetamine|drug\s+overdose|injecting\s+drugs)\b/i,
  },
];

export interface DeterministicSafetyResult {
  allowed: boolean;
  categories: string[];
}

/**
 * Deterministic child-safety pre-filter for illustration prompts, styles, and
 * character descriptions. Runs unconditionally before spending credits or
 * invoking upstream image providers.
 */
export function checkIllustrationSafetyInput(
  segments: ReadonlyArray<string | undefined | null>,
): DeterministicSafetyResult {
  const combined = segments
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .join("\n");
  if (!combined) return { allowed: true, categories: [] };

  const matched = new Set<string>();
  for (const rule of UNSAFE_ILLUSTRATION_PATTERNS) {
    if (rule.re.test(combined)) {
      matched.add(rule.category);
    }
  }
  return {
    allowed: matched.size === 0,
    categories: [...matched],
  };
}

// ---------------------------------------------------------------------------
// AI Text Gateway Core (Billing Policy Isolation + Bounded Reads)
// ---------------------------------------------------------------------------

export type AIBillingPolicy = "platform" | "byok_only";

export interface QuotaPolicyInput {
  allowed: boolean;
  billingPolicy?: AIBillingPolicy;
  reason?: string;
}

/**
 * Derives the authoritative server-side AI billing policy strictly from a
 * verified quota decision (never from client request-body fields).
 * Returns `null` when quota is denied or unavailable (fail closed).
 */
export function deriveServerBillingPolicy(
  quota: QuotaPolicyInput | null | undefined,
): AIBillingPolicy | null {
  if (!quota || quota.allowed !== true) return null;
  return quota.billingPolicy === "byok_only" ? "byok_only" : "platform";
}

/**
 * Executes the full caller flow:
 *   server quota check -> authoritative billing policy -> user AI context load
 *   -> async pipeline callback (preserving `billingPolicy` across nested async
 *   hops even if BYOK providers become unavailable before context loading).
 */
export interface StoryPipelinePolicyResult<T> {
  ok: boolean;
  value?: T;
  billingPolicy?: AIBillingPolicy;
  reason?: string;
}

export async function runStoryPipelineWithBillingPolicy<T>(deps: {
  userId: string;
  isAdmin?: boolean;
  enforceQuota: (userId: string) => Promise<QuotaPolicyInput>;
  loadUserContext: (
    userId: string,
    opts: { billingPolicy: AIBillingPolicy },
  ) => Promise<TextGatewayContext>;
  runPipeline: (ctx: TextGatewayContext) => Promise<T>;
}): Promise<StoryPipelinePolicyResult<T>> {
  let billingPolicy: AIBillingPolicy = "platform";
  if (!deps.isAdmin) {
    let quota: QuotaPolicyInput;
    try {
      quota = await deps.enforceQuota(deps.userId);
    } catch {
      return { ok: false, reason: "quota_check_unavailable" };
    }
    const derived = deriveServerBillingPolicy(quota);
    if (!derived) {
      return { ok: false, reason: quota?.reason ?? "quota_exceeded" };
    }
    billingPolicy = derived;
  }

  const loaded = await deps.loadUserContext(deps.userId, { billingPolicy });
  // Never downgrade an authoritative `byok_only` policy even if context loading
  // returned zero active providers or omitted `billingPolicy`.
  const effectiveCtx: TextGatewayContext = {
    textProviders: loaded.textProviders ?? [],
    billingPolicy:
      billingPolicy === "byok_only" || loaded.billingPolicy === "byok_only"
        ? "byok_only"
        : "platform",
  };

  const value = await deps.runPipeline(effectiveCtx);
  return {
    ok: true,
    value,
    billingPolicy: effectiveCtx.billingPolicy ?? billingPolicy,
  };
}

export interface TextGatewayProvider {
  source: "user" | "platform";
  name: string;
  url: string;
  key: string;
  models: string[];
  extraHeaders?: Record<string, string>;
}

export interface TextGatewayContext {
  textProviders: TextGatewayProvider[];
  billingPolicy?: AIBillingPolicy;
}

export interface TextGatewayCallOpts {
  model?: string;
  system: string;
  user: string;
  responseFormat?: "json_object" | "text";
  temperature?: number;
  maxTokens?: number;
}

export interface TextGatewayRuntimeDeps {
  context?: TextGatewayContext;
  platformGeminiKey?: string;
  platformGeminiUrl?: string;
  platformGeminiModels?: string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retryDelaysMs?: number[];
  maxResponseBytes?: number;
  maxErrorBytes?: number;
  onLog?: (level: "info" | "warn" | "error", msg: string) => void;
}

export class TextGatewayError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "TextGatewayError";
  }
}

const DEFAULT_GEMINI_URL =
  "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const DEFAULT_GEMINI_MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite"];
const DEFAULT_TEXT_RETRY_DELAYS_MS = [1000, 2000, 4000];
const RETRYABLE_TEXT_STATUSES: ReadonlySet<number> = new Set([
  408, 429, 500, 502, 503, 504,
]);

function normalizeGeminiModel(m: string): string {
  return m.replace(/^google\//, "");
}

/**
 * Resolves the ordered provider list while strictly enforcing the server-derived
 * billing policy:
 * - When `billingPolicy === "byok_only"` OR active BYOK `textProviders` are
 *   present, platform `GEMINI_API_KEY` is NEVER appended as a fallback.
 * - If `billingPolicy === "byok_only"` and zero BYOK providers are available
 *   (e.g. expired/revoked/disabled keys), returns `[]` so the gateway fails
 *   safely without consuming platform credentials.
 * - Platform Gemini is used ONLY when `billingPolicy !== "byok_only"` and no
 *   BYOK text providers are active.
 */
export function resolveTextGatewayProviders(
  deps: Pick<
    TextGatewayRuntimeDeps,
    "context" | "platformGeminiKey" | "platformGeminiUrl" | "platformGeminiModels"
  >,
  modelOverride?: string,
): { providers: TextGatewayProvider[]; byokOnly: boolean } {
  const ctx = deps.context;
  const userProviders = (ctx?.textProviders ?? []).filter(
    (p) => p && typeof p.url === "string" && typeof p.key === "string" && p.key.length > 0,
  );
  const byokOnly = ctx?.billingPolicy === "byok_only" || userProviders.length > 0;

  if (byokOnly) {
    return {
      providers: userProviders.map((up) => ({ ...up, source: "user" })),
      byokOnly: true,
    };
  }

  const list: TextGatewayProvider[] = [];
  const geminiKey = (deps.platformGeminiKey ?? "").trim();
  if (geminiKey.length > 0) {
    const baseModels = deps.platformGeminiModels ?? DEFAULT_GEMINI_MODELS;
    const normalized = modelOverride ? normalizeGeminiModel(modelOverride) : "";
    const models = normalized
      ? [normalized, ...baseModels.filter((m) => m !== normalized)]
      : [...baseModels];
    list.push({
      source: "platform",
      name: "gemini",
      url: deps.platformGeminiUrl ?? DEFAULT_GEMINI_URL,
      key: geminiKey,
      models,
    });
  }
  return { providers: list, byokOnly: false };
}

async function cancelResponseBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    /* ignore cancel errors */
  }
}

async function readBoundedTextBody(
  res: Response,
  maxBytes: number,
): Promise<{ ok: boolean; text?: string; reason?: "too_large" | "read_error" }> {
  const read = await readBoundedResponseBytes(res, maxBytes);
  if (!read.ok || !read.bytes) {
    return { ok: false, reason: read.reason ?? "read_error" };
  }
  try {
    return { ok: true, text: new TextDecoder("utf-8").decode(read.bytes) };
  } catch {
    return { ok: false, reason: "read_error" };
  }
}

async function callTextProviderWithRetries(
  fetchImpl: typeof fetch,
  provider: TextGatewayProvider,
  model: string,
  body: Record<string, unknown>,
  timeoutMs: number,
  retryDelaysMs: number[],
  onLog?: (level: "info" | "warn" | "error", msg: string) => void,
): Promise<{ response?: Response; threw?: string }> {
  let lastResp: Response | undefined;
  let lastThrew: string | undefined;

  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    const fetched = await fetchTrustedProvider(
      fetchImpl,
      provider.url,
      TRUSTED_TEXT_HOSTS,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${provider.key}`,
          "Content-Type": "application/json",
          ...(provider.extraHeaders ?? {}),
        },
        body: JSON.stringify({ ...body, model }),
      },
      timeoutMs,
    );

    if (!fetched.ok || !fetched.response) {
      lastThrew = `provider_${fetched.reason ?? "network_error"}`;
      const delay = retryDelaysMs[attempt];
      if (delay === undefined) return { threw: lastThrew };
      onLog?.(
        "warn",
        `[sel/gateway] ${provider.name}:${model} failed (${lastThrew}); retry in ${delay}ms`,
      );
      if (delay > 0) await new Promise((res) => setTimeout(res, delay));
      continue;
    }

    const r = fetched.response;
    if (r.ok) return { response: r };
    lastResp = r;
    if (!RETRYABLE_TEXT_STATUSES.has(r.status)) return { response: r };
    const delay = retryDelaysMs[attempt];
    if (delay === undefined) return { response: r };
    onLog?.(
      "warn",
      `[sel/gateway] ${provider.name}:${model} -> ${r.status}; retry in ${delay}ms (attempt ${attempt + 1}/${retryDelaysMs.length})`,
    );
    // Discard retryable response body without buffering it in memory.
    await cancelResponseBody(r);
    if (delay > 0) await new Promise((res) => setTimeout(res, delay));
  }

  return lastResp ? { response: lastResp } : { threw: lastThrew };
}

/**
 * Executes a text chat completion through the resolved providers with strict
 * BYOK-only billing isolation and bounded response reads (2 MiB default).
 */
export async function executeTextGatewayChat(
  opts: TextGatewayCallOpts,
  deps: TextGatewayRuntimeDeps,
): Promise<string> {
  const body: Record<string, unknown> = {
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: opts.user },
    ],
    max_tokens: opts.maxTokens ?? 3000,
  };
  if (opts.temperature !== undefined) body.temperature = opts.temperature;
  if (opts.responseFormat === "json_object") {
    body.response_format = { type: "json_object" };
  }

  const { providers, byokOnly } = resolveTextGatewayProviders(deps, opts.model);
  if (providers.length === 0) {
    throw new TextGatewayError(
      byokOnly ? 402 : 500,
      byokOnly
        ? "BYOK AI provider unavailable"
        : "No AI provider configured",
    );
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 25_000;
  const retryDelaysMs = deps.retryDelaysMs ?? DEFAULT_TEXT_RETRY_DELAYS_MS;
  const maxResponseBytes = deps.maxResponseBytes ?? MAX_TEXT_RESPONSE_BYTES;
  const maxErrorBytes = deps.maxErrorBytes ?? MAX_ERROR_RESPONSE_BYTES;

  let lastStatus = 500;
  let lastReason = "provider_unavailable";

  for (const p of providers) {
    for (const m of p.models) {
      deps.onLog?.("info", `[sel/gateway] chat ${p.name}:${m}`);
      const { response: r, threw } = await callTextProviderWithRetries(
        fetchImpl,
        p,
        m,
        body,
        timeoutMs,
        retryDelaysMs,
        deps.onLog,
      );
      if (!r) {
        lastStatus = 504;
        lastReason = threw ?? "network_error";
        deps.onLog?.("error", `[sel/gateway] ${p.name}:${m} failed after retries: ${lastReason}`);
        continue;
      }

      if (!r.ok) {
        lastStatus = r.status;
        const errRead = await readBoundedTextBody(r, maxErrorBytes);
        lastReason = errRead.ok && errRead.text
          ? redactSecrets(errRead.text).slice(0, 120)
          : `http_${r.status}`;
        deps.onLog?.("error", `[sel/gateway] ${p.name}:${m} -> ${r.status}`);
        if (r.status === 401 || r.status === 403) break;
        if (![402, 429, 404, 500, 502, 503, 504].includes(r.status)) break;
        continue;
      }

      const okRead = await readBoundedTextBody(r, maxResponseBytes);
      if (!okRead.ok || typeof okRead.text !== "string") {
        lastStatus = 502;
        lastReason = okRead.reason === "too_large" ? "response_too_large" : "response_read_error";
        deps.onLog?.("error", `[sel/gateway] ${p.name}:${m} ${lastReason}`);
        continue;
      }

      let data: Record<string, unknown>;
      try {
        data = JSON.parse(okRead.text) as Record<string, unknown>;
      } catch {
        lastStatus = 502;
        lastReason = "invalid_provider_json";
        deps.onLog?.("error", `[sel/gateway] ${p.name}:${m} invalid JSON envelope`);
        continue;
      }

      const choices = data?.choices as Array<{ message?: { content?: unknown } }> | undefined;
      const content = choices?.[0]?.message?.content;
      return typeof content === "string" ? content : "";
    }
  }

  throw new TextGatewayError(
    lastStatus,
    `AI gateway ${lastStatus}: ${redactSecrets(lastReason).slice(0, 120)}`,
  );
}

/**
 * Executes a strict JSON chat completion through the resolved providers with
 * strict BYOK-only billing isolation and bounded response reads (2 MiB default).
 */
export async function executeTextGatewayJson<T = unknown>(
  opts: TextGatewayCallOpts,
  deps: TextGatewayRuntimeDeps,
): Promise<T> {
  const body: Record<string, unknown> = {
    messages: [
      {
        role: "system",
        content: `${opts.system}\n\nReturn ONLY strict, parseable JSON. No markdown, no comments, no trailing commas, no missing values.`,
      },
      { role: "user", content: opts.user },
    ],
    response_format: { type: "json_object" },
    max_tokens: opts.maxTokens ?? 6000,
  };
  if (opts.temperature !== undefined) body.temperature = opts.temperature;

  const { providers, byokOnly } = resolveTextGatewayProviders(deps, opts.model);
  if (providers.length === 0) {
    throw new TextGatewayError(
      byokOnly ? 402 : 500,
      byokOnly
        ? "BYOK AI provider unavailable"
        : "No AI provider configured",
    );
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 25_000;
  const retryDelaysMs = deps.retryDelaysMs ?? DEFAULT_TEXT_RETRY_DELAYS_MS;
  const maxResponseBytes = deps.maxResponseBytes ?? MAX_TEXT_RESPONSE_BYTES;
  const maxErrorBytes = deps.maxErrorBytes ?? MAX_ERROR_RESPONSE_BYTES;

  let lastStatus = 500;
  let lastReason = "provider_unavailable";

  for (const p of providers) {
    for (const m of p.models) {
      deps.onLog?.("info", `[sel/gateway] json ${p.name}:${m}`);
      const { response: r, threw } = await callTextProviderWithRetries(
        fetchImpl,
        p,
        m,
        body,
        timeoutMs,
        retryDelaysMs,
        deps.onLog,
      );
      if (!r) {
        lastStatus = 504;
        lastReason = threw ?? "network_error";
        deps.onLog?.("error", `[sel/gateway] json ${p.name}:${m} failed after retries: ${lastReason}`);
        continue;
      }

      if (!r.ok) {
        lastStatus = r.status;
        const errRead = await readBoundedTextBody(r, maxErrorBytes);
        lastReason = errRead.ok && errRead.text
          ? redactSecrets(errRead.text).slice(0, 120)
          : `http_${r.status}`;
        deps.onLog?.("error", `[sel/gateway] json ${p.name}:${m} -> ${r.status}`);
        if (r.status === 401 || r.status === 403) break;
        if (![402, 429, 404, 500, 502, 503, 504].includes(r.status)) break;
        continue;
      }

      const okRead = await readBoundedTextBody(r, maxResponseBytes);
      if (!okRead.ok || typeof okRead.text !== "string") {
        lastStatus = 502;
        lastReason = okRead.reason === "too_large" ? "response_too_large" : "response_read_error";
        deps.onLog?.("error", `[sel/gateway] json ${p.name}:${m} ${lastReason}`);
        continue;
      }

      let envelope: Record<string, unknown>;
      try {
        envelope = JSON.parse(okRead.text) as Record<string, unknown>;
      } catch {
        lastStatus = 502;
        lastReason = "invalid_provider_json";
        deps.onLog?.("error", `[sel/gateway] json ${p.name}:${m} invalid JSON envelope`);
        continue;
      }

      const choices = envelope?.choices as Array<{ message?: { content?: unknown } }> | undefined;
      const raw = typeof choices?.[0]?.message?.content === "string"
        ? choices[0].message.content
        : "";
      const cleaned = raw.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
      try {
        return JSON.parse(cleaned) as T;
      } catch {
        lastStatus = 502;
        lastReason = "AI returned invalid JSON";
        deps.onLog?.("error", `[sel/gateway] invalid JSON content ${p.name}:${m}`);
      }
    }
  }

  throw new TextGatewayError(
    lastStatus,
    redactSecrets(lastReason).slice(0, 120) || "AI JSON gateway failed",
  );
}
