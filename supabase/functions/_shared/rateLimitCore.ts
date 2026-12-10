/**
 * Pure, testable sliding-window rate limiter and proxy-aware client identifier
 * core for Supabase Edge Functions (Task 2F-1D-C).
 *
 * Pure Web-Standard TypeScript (no Deno globals Required at module load, no
 * remote `https://esm.sh/...` URL imports, no `console.*` secret logging) so
 * the exact same rate-limit enforcement executes in Supabase Edge Functions
 * (Deno) and in Vitest security tests (Node/jsdom).
 *
 * Security invariants:
 *   1. Fail-closed on all infrastructure, credential, and database errors:
 *      - Missing/invalid `SUPABASE_URL` or `SUPABASE_SERVICE_ROLE_KEY`, client
 *        initialization failures, missing tables (`42P01`), SELECT errors on
 *        `rate_limit_blocks` or `rate_limit_events`, null/NaN/negative counts,
 *        INSERT errors on `rate_limit_events` or `rate_limit_blocks`, and
 *        unexpected exceptions all return `{ allowed: false, status: 503,
 *        reason: "rate_limiter_unavailable", error: "rate_limiter_unavailable" }`.
 *      - Never falls back to `count ?? 0` or silently ignores INSERT failures.
 *   2. Distinguishes legitimate quota/block exhaustion (HTTP 429) from
 *      rate-limiter infrastructure failure (HTTP 503) with closed machine error
 *      codes and zero leakage of raw Postgres/PostgREST error messages.
 *   3. Serializes concurrent checks per `(endpoint, identifier)` within an
 *      isolate via a FIFO async mutex (`withRateLimitLock`) and evaluates all
 *      rules in `checkRateLimits` before inserting at most ONE event row per
 *      allowed request (fixing multi-window duplicate event inserts and
 *      intra-isolate TOCTOU races).
 *   4. Defends against IP spoofing via untrusted forwarding headers:
 *      - Authenticated users are always keyed by server-verified user ID
 *        (`u:<userId>`) via `auth.getUser(token)`, rejecting the public
 *        `SUPABASE_ANON_KEY` and ignoring all IP headers.
 *      - Anonymous requests NEVER trust arbitrary client-supplied forwarding
 *        headers (`X-Forwarded-For`, `X-Real-IP`, `CF-Connecting-IP`,
 *        `True-Client-IP`, etc.) unless a verified proxy trust boundary is
 *        active (either a constant-time verified `X-Proxy-Secret` matching
 *        `RATE_LIMIT_TRUSTED_PROXY_SECRET` or explicit `trustProxyHeaders`).
 *      - Even when the proxy boundary is verified, `X-Forwarded-For` uses the
 *        rightmost proxy-appended hop (never the client-controlled leftmost
 *        hop), and all IPs are validated and canonicalized (collapsing
 *        IPv4-mapped IPv6 `::ffff:a.b.c.d` and RFC 5952 IPv6 representations).
 */

import { isSafeUserId, timingSafeEqual } from "./backupAuth.ts";
import {
  extractStrictBearerToken,
  isPublicAnonKeyToken,
} from "./privilegedRoles.ts";

export const DEFAULT_FAIL_CLOSED_RETRY_AFTER_SEC = 60;
const MIN_PROXY_SECRET_LENGTH = 16;
const MAX_IDENTIFIER_LEN = 256;
const MAX_ENDPOINT_LEN = 128;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const IPV4_MAPPED_HEX_RE =
  /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i;
const IPV4_MAPPED_DOT_RE =
  /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i;
const IPV6_ALLOWED_CHARS_RE = /^[0-9a-fA-F:.]+$/;

export interface RateLimitRule {
  windowSec: number;
  max: number;
  /** Optional: block the identifier on this endpoint for N seconds after the window is exceeded. */
  blockSec?: number;
}

export type RateLimitDenyReason =
  | "blocked"
  | "rate_limited"
  | "rate_limiter_unavailable";

export interface RateLimitResult {
  allowed: boolean;
  retryAfter: number; // seconds
  remaining: number;
  reason?: RateLimitDenyReason;
  /** HTTP status code: 200 when allowed, 429 when rate-limited/blocked, 503 on limiter infrastructure error. */
  status?: 200 | 429 | 503;
  /** Closed machine error code for denial responses. Never contains internal DB error strings. */
  error?: "rate_limited" | "rate_limiter_unavailable";
}

export interface RateLimitBlockRow {
  blocked_until?: unknown;
}

export interface RateLimitDbClient {
  auth?: {
    getUser(token: string): Promise<{
      data?: { user?: { id?: string | null } | null } | null;
      error?: { message?: string } | null;
    }>;
  };
  rpc?: (
    fn: string,
    args?: Record<string, unknown>,
  ) => Promise<{
    data: unknown;
    error: { message?: string; code?: string } | null;
  }>;
  from(table: string): any;
}

export interface ExtractClientIpOptions {
  /** Verified transport/socket address supplied by the runtime, if available. */
  remoteAddr?: string | null;
  /**
   * Whether platform proxy headers are trusted when no `trustedProxySecret` is configured.
   * Defaults to `false` so client-supplied headers cannot spoof rate-limit buckets.
   */
  trustProxyHeaders?: boolean;
  /**
   * Optional shared secret (`RATE_LIMIT_TRUSTED_PROXY_SECRET`, min 16 chars)
   * verified in constant time against `X-Proxy-Secret` / `X-Rate-Limit-Proxy-Secret`.
   */
  trustedProxySecret?: string;
  /** Public anon key (rejected as a proxy secret). */
  supabaseAnonKey?: string;
}

export interface RateLimitRuntimeDeps extends ExtractClientIpOptions {
  getAdminClient: () => RateLimitDbClient;
  verifyUserToken?: (token: string) => Promise<{ id: string } | null>;
  now?: () => number;
  /**
   * When `true` (default in Edge Function runtime `_shared/rateLimit.ts`),
   * enforces cross-isolate atomicity via `public.check_and_record_rate_limit`
   * RPC and fails closed (`503`) if `sb.rpc` is absent or returns an error.
   */
  requireAtomicRpc?: boolean;
}

/** Per-(endpoint, identifier) FIFO mutex chains for intra-isolate concurrency serialization. */
const activeRateLimitLocks = new Map<string, Promise<unknown>>();

function withRateLimitLock<T>(
  lockKey: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = activeRateLimitLocks.get(lockKey) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const tracked = next.finally(() => {
    if (activeRateLimitLocks.get(lockKey) === tracked) {
      activeRateLimitLocks.delete(lockKey);
    }
  });
  activeRateLimitLocks.set(lockKey, tracked);
  return next;
}

function failClosedUnavailable(
  retryAfter = DEFAULT_FAIL_CLOSED_RETRY_AFTER_SEC,
): RateLimitResult {
  const safeRetry =
    Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.max(1, Math.ceil(retryAfter))
      : DEFAULT_FAIL_CLOSED_RETRY_AFTER_SEC;
  return {
    allowed: false,
    status: 503,
    retryAfter: safeRetry,
    remaining: 0,
    reason: "rate_limiter_unavailable",
    error: "rate_limiter_unavailable",
  };
}

function isSafeRateLimitKey(value: unknown, maxLen: number): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return false;
  if (CONTROL_CHAR_RE.test(trimmed)) return false;
  return true;
}

function isValidRateLimitRule(rule: unknown): rule is RateLimitRule {
  if (!rule || typeof rule !== "object") return false;
  const r = rule as RateLimitRule;
  if (
    typeof r.windowSec !== "number" ||
    !Number.isFinite(r.windowSec) ||
    r.windowSec <= 0
  ) {
    return false;
  }
  if (typeof r.max !== "number" || !Number.isFinite(r.max) || r.max <= 0) {
    return false;
  }
  if (
    r.blockSec !== undefined &&
    (typeof r.blockSec !== "number" ||
      !Number.isFinite(r.blockSec) ||
      r.blockSec < 0)
  ) {
    return false;
  }
  return true;
}

function parseCanonicalIpv4(candidate: string): string | null {
  const parts = candidate.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums.join(".");
}

/**
 * Validates and canonicalizes an IPv4 or IPv6 literal.
 * - Rejects hostnames, ports, CIDR suffixes, zone indices, and arbitrary text.
 * - Collapses IPv4-mapped IPv6 (`::ffff:192.0.2.1` or `::ffff:c000:0201`) to
 *   canonical dotted-quad IPv4 (`192.0.2.1`) so dual-stack notations share the
 *   same rate-limit bucket.
 * - Canonicalizes IPv6 via RFC 5952 lowercase compression (`2001:0DB8:0:0::1`
 *   -> `2001:db8::1`).
 */
export function normalizeValidIpLiteral(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let candidate = raw.trim();
  if (
    candidate.length === 0 ||
    candidate.length > 64 ||
    CONTROL_CHAR_RE.test(candidate)
  ) {
    return null;
  }

  // Strip surrounding brackets only if both `[` and `]` wrap an IPv6 candidate.
  if (candidate.startsWith("[") && candidate.endsWith("]")) {
    candidate = candidate.slice(1, -1);
    if (!candidate.includes(":")) return null;
  }

  // 1. Direct IPv4
  if (!candidate.includes(":")) {
    return parseCanonicalIpv4(candidate);
  }

  // 2. Dotted IPv4-mapped IPv6 (`::ffff:203.0.113.5`)
  const dottedMapped = IPV4_MAPPED_DOT_RE.exec(candidate);
  if (dottedMapped) {
    return parseCanonicalIpv4(dottedMapped[1]);
  }

  // 3. IPv6 validation and RFC 5952 normalization via WHATWG URL parser
  if (!IPV6_ALLOWED_CHARS_RE.test(candidate)) {
    return null;
  }
  try {
    const parsed = new URL(`http://[${candidate}]/`);
    const host = parsed.hostname;
    if (!host.startsWith("[") || !host.endsWith("]")) return null;
    const normalizedV6 = host.slice(1, -1).toLowerCase();

    // Collapse hex IPv4-mapped IPv6 (`::ffff:cb00:7105` -> `203.0.113.5`)
    const hexMapped = IPV4_MAPPED_HEX_RE.exec(normalizedV6);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1], 16);
      const lo = parseInt(hexMapped[2], 16);
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }

    return normalizedV6;
  } catch {
    return null;
  }
}

function isProxyBoundaryVerified(
  req: Request,
  opts?: ExtractClientIpOptions,
): boolean {
  const configuredSecret = (opts?.trustedProxySecret ?? "").trim();
  const anonKey = (opts?.supabaseAnonKey ?? "").trim();
  const secretUsable =
    configuredSecret.length >= MIN_PROXY_SECRET_LENGTH &&
    !(anonKey.length > 0 && timingSafeEqual(configuredSecret, anonKey));

  const rawProxyHeader =
    req.headers.get("x-proxy-secret") ??
    req.headers.get("x-rate-limit-proxy-secret");

  if (rawProxyHeader !== null) {
    const provided = rawProxyHeader.trim();
    return (
      provided.length > 0 &&
      secretUsable &&
      timingSafeEqual(provided, configuredSecret)
    );
  }

  if (secretUsable) {
    // When a proxy secret is configured on the server, requests lacking the
    // matching secret header are never trusted to supply forwarding headers.
    return false;
  }

  return opts?.trustProxyHeaders === true;
}

/**
 * Extracts a canonical client IP string (or `"unknown"`) from `req`.
 *
 * Security behavior:
 *   - Without a verified proxy trust boundary (`isProxyBoundaryVerified === false`),
 *     ALL client-supplied forwarding headers (`X-Forwarded-For`, `X-Real-IP`,
 *     `CF-Connecting-IP`, `True-Client-IP`, etc.) are ignored so attackers
 *     cannot bypass anonymous IP rate limits by rotating headers.
 *   - With a verified proxy trust boundary:
 *     1. Prefers single-value `cf-connecting-ip` if valid.
 *     2. Otherwise inspects `x-forwarded-for` and selects the RIGHTMOST
 *        proxy-appended hop (never the client-controlled leftmost hop).
 *     3. Otherwise inspects single-value `x-real-ip` if valid.
 *     4. Validates and canonicalizes the IP literal, falling back to
 *        `opts?.remoteAddr` or `"unknown"`.
 */
export function extractClientIp(
  req: Request,
  opts?: ExtractClientIpOptions,
): string {
  const verifiedRemote = normalizeValidIpLiteral(opts?.remoteAddr);

  if (!isProxyBoundaryVerified(req, opts)) {
    return verifiedRemote ?? "unknown";
  }

  // 1. Cloudflare edge header (must be a single valid IP literal, no comma list).
  const cfRaw = req.headers.get("cf-connecting-ip");
  if (cfRaw !== null && !cfRaw.includes(",")) {
    const cfIp = normalizeValidIpLiteral(cfRaw);
    if (cfIp) return cfIp;
  }

  // 2. X-Forwarded-For: take the RIGHTMOST hop appended by the trusted proxy.
  const xffRaw = req.headers.get("x-forwarded-for");
  if (xffRaw !== null && xffRaw.trim().length > 0) {
    const hops = xffRaw
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (hops.length > 0) {
      const rightmostHop = hops[hops.length - 1];
      const xffIp = normalizeValidIpLiteral(rightmostHop);
      if (xffIp) return xffIp;
    }
  }

  // 3. Single-value X-Real-IP from trusted proxy.
  const realIpRaw = req.headers.get("x-real-ip");
  if (realIpRaw !== null && !realIpRaw.includes(",")) {
    const realIp = normalizeValidIpLiteral(realIpRaw);
    if (realIp) return realIp;
  }

  return verifiedRemote ?? "unknown";
}

/**
 * Builds a stable rate-limit identifier from an incoming request:
 *   - If a valid, non-anon-key Bearer JWT resolves to a verified Supabase Auth
 *     user via `verifyUserToken` / `auth.getUser(token)`, returns `u:<userId>`
 *     (ignoring any IP headers).
 *   - Otherwise returns `ip:<extractClientIp(req, deps)>`.
 */
export async function identifierFromRequestWithDeps(
  req: Request,
  deps: RateLimitRuntimeDeps,
): Promise<string> {
  const token = extractStrictBearerToken(req.headers.get("Authorization"));
  if (token && !isPublicAnonKeyToken(token, deps.supabaseAnonKey)) {
    try {
      let userId = "";
      if (deps.verifyUserToken) {
        const verified = await deps.verifyUserToken(token);
        userId =
          verified && typeof verified.id === "string" ? verified.id.trim() : "";
      } else {
        const sb = deps.getAdminClient();
        if (sb?.auth?.getUser) {
          const { data, error } = await sb.auth.getUser(token);
          if (!error && typeof data?.user?.id === "string") {
            userId = data.user.id.trim();
          }
        }
      }
      if (userId && isSafeUserId(userId)) {
        return `u:${userId}`;
      }
    } catch {
      /* fall through to spoofing-resistant IP bucket */
    }
  }

  const ip = extractClientIp(req, deps);
  return `ip:${ip}`;
}

function parseAtomicRpcResult(raw: unknown): RateLimitResult | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.allowed !== "boolean") return null;

  const remaining =
    typeof r.remaining === "number" && Number.isFinite(r.remaining) && r.remaining >= 0
      ? Math.floor(r.remaining)
      : null;
  const retryAfterRaw =
    typeof r.retry_after === "number" && Number.isFinite(r.retry_after) && r.retry_after >= 0
      ? Math.ceil(r.retry_after)
      : null;
  if (remaining === null || retryAfterRaw === null) return null;

  if (r.allowed === true) {
    return {
      allowed: true,
      status: 200,
      retryAfter: 0,
      remaining,
    };
  }

  const reason: RateLimitDenyReason =
    r.reason === "blocked" ? "blocked" : "rate_limited";
  return {
    allowed: false,
    status: 429,
    retryAfter: Math.max(1, retryAfterRaw),
    remaining: 0,
    reason,
    error: "rate_limited",
  };
}

async function evaluateAndRecordRulesUnlocked(
  identifier: string,
  endpoint: string,
  rules: RateLimitRule[],
  deps: RateLimitRuntimeDeps,
): Promise<RateLimitResult> {
  let sb: RateLimitDbClient;
  try {
    sb = deps.getAdminClient();
    if (!sb) {
      return failClosedUnavailable();
    }
  } catch {
    return failClosedUnavailable();
  }

  // Preferred cross-isolate atomic path: single Postgres transaction with
  // `pg_advisory_xact_lock` via `public.check_and_record_rate_limit`.
  if (deps.requireAtomicRpc === true || typeof sb.rpc === "function") {
    if (typeof sb.rpc !== "function") {
      return failClosedUnavailable();
    }
    try {
      const normalizedRules = rules.map((rule) => ({
        windowSec: Math.ceil(rule.windowSec),
        max: Math.floor(rule.max),
        ...(rule.blockSec && rule.blockSec > 0
          ? { blockSec: Math.ceil(rule.blockSec) }
          : {}),
      }));
      const rpcRes = await sb.rpc("check_and_record_rate_limit", {
        _identifier: identifier,
        _endpoint: endpoint,
        _rules: normalizedRules,
      });
      if (!rpcRes || rpcRes.error) {
        return failClosedUnavailable();
      }
      const parsed = parseAtomicRpcResult(rpcRes.data);
      return parsed ?? failClosedUnavailable();
    } catch {
      return failClosedUnavailable();
    }
  }

  if (typeof sb.from !== "function") {
    return failClosedUnavailable();
  }

  const nowMs = deps.now ? deps.now() : Date.now();
  if (!Number.isFinite(nowMs) || nowMs <= 0) {
    return failClosedUnavailable();
  }
  const nowIso = new Date(nowMs).toISOString();

  try {
    // 1. Check active block in `rate_limit_blocks`.
    const blocksRes = await sb
      .from("rate_limit_blocks")
      .select("blocked_until")
      .eq("identifier", identifier)
      .eq("endpoint", endpoint)
      .gt("blocked_until", nowIso)
      .order("blocked_until", { ascending: false })
      .limit(1);

    if (
      !blocksRes ||
      blocksRes.error ||
      blocksRes.data === null ||
      !Array.isArray(blocksRes.data)
    ) {
      return failClosedUnavailable();
    }

    if (blocksRes.data.length > 0) {
      const rawUntil = blocksRes.data[0]?.blocked_until;
      const untilMs =
        typeof rawUntil === "string" ? new Date(rawUntil).getTime() : NaN;
      const retryAfter = Number.isFinite(untilMs)
        ? Math.max(1, Math.ceil((untilMs - nowMs) / 1000))
        : DEFAULT_FAIL_CLOSED_RETRY_AFTER_SEC;
      return {
        allowed: false,
        status: 429,
        retryAfter,
        remaining: 0,
        reason: "blocked",
        error: "rate_limited",
      };
    }

    // 2. Check sliding-window event counts across ALL configured rules BEFORE
    //    inserting a new event row.
    let minRemaining = Number.POSITIVE_INFINITY;

    for (const rule of rules) {
      const windowStartIso = new Date(
        nowMs - rule.windowSec * 1000,
      ).toISOString();
      const countRes = await sb
        .from("rate_limit_events")
        .select("id", { count: "exact", head: true })
        .eq("identifier", identifier)
        .eq("endpoint", endpoint)
        .gte("created_at", windowStartIso);

      if (
        !countRes ||
        countRes.error ||
        typeof countRes.count !== "number" ||
        !Number.isFinite(countRes.count) ||
        countRes.count < 0
      ) {
        return failClosedUnavailable();
      }

      const used = countRes.count;
      if (used >= rule.max) {
        if (rule.blockSec && rule.blockSec > 0) {
          const blockSec = Math.max(1, Math.ceil(rule.blockSec));
          const blockInsRes = await sb.from("rate_limit_blocks").insert({
            identifier,
            endpoint,
            reason: `exceeded ${rule.max}/${rule.windowSec}s`,
            blocked_until: new Date(nowMs + blockSec * 1000).toISOString(),
          });
          if (!blockInsRes || blockInsRes.error) {
            return failClosedUnavailable();
          }
          return {
            allowed: false,
            status: 429,
            retryAfter: blockSec,
            remaining: 0,
            reason: "blocked",
            error: "rate_limited",
          };
        }

        return {
          allowed: false,
          status: 429,
          retryAfter: Math.max(1, Math.ceil(rule.windowSec)),
          remaining: 0,
          reason: "rate_limited",
          error: "rate_limited",
        };
      }

      const ruleRemaining = Math.max(0, rule.max - used - 1);
      if (ruleRemaining < minRemaining) {
        minRemaining = ruleRemaining;
      }
    }

    // 3. Record this hit in `rate_limit_events` and fail closed if the INSERT fails.
    const insRes = await sb
      .from("rate_limit_events")
      .insert({ identifier, endpoint });
    if (!insRes || insRes.error) {
      return failClosedUnavailable();
    }

    return {
      allowed: true,
      status: 200,
      retryAfter: 0,
      remaining: Number.isFinite(minRemaining) ? minRemaining : 0,
    };
  } catch {
    return failClosedUnavailable();
  }
}

/**
 * Checks multiple sliding-window rules and records at most ONE event hit when
 * all rules pass. Serialized per `(endpoint, identifier)` within the isolate
 * and fail-closed (`allowed: false, status: 503`) on any database or runtime error.
 */
export async function checkRateLimitsWithDeps(
  identifier: string,
  endpoint: string,
  rules: RateLimitRule[],
  deps: RateLimitRuntimeDeps,
): Promise<RateLimitResult> {
  if (
    !isSafeRateLimitKey(identifier, MAX_IDENTIFIER_LEN) ||
    !isSafeRateLimitKey(endpoint, MAX_ENDPOINT_LEN)
  ) {
    return failClosedUnavailable();
  }
  if (!Array.isArray(rules) || rules.length === 0) {
    return failClosedUnavailable();
  }
  for (const rule of rules) {
    if (!isValidRateLimitRule(rule)) {
      return failClosedUnavailable();
    }
  }

  const cleanIdentifier = identifier.trim();
  const cleanEndpoint = endpoint.trim();
  const lockKey = `${cleanEndpoint}\0${cleanIdentifier}`;

  try {
    return await withRateLimitLock(lockKey, () =>
      evaluateAndRecordRulesUnlocked(
        cleanIdentifier,
        cleanEndpoint,
        rules,
        deps,
      ),
    );
  } catch {
    return failClosedUnavailable();
  }
}

/**
 * Checks + records a single sliding-window rule.
 */
export async function checkRateLimitWithDeps(
  identifier: string,
  endpoint: string,
  rule: RateLimitRule,
  deps: RateLimitRuntimeDeps,
): Promise<RateLimitResult> {
  if (!isValidRateLimitRule(rule)) {
    return failClosedUnavailable();
  }
  return await checkRateLimitsWithDeps(identifier, endpoint, [rule], deps);
}

/**
 * Builds an HTTP denial Response for a failed `RateLimitResult`:
 *   - HTTP 429 (`{ error: "rate_limited", reason: "rate_limited" | "blocked", retry_after }`)
 *     for legitimate rate-limit or block exhaustion.
 *   - HTTP 503 (`{ error: "rate_limiter_unavailable", reason: "rate_limiter_unavailable", retry_after }`)
 *     when rate-limiter enforcement could not be verified due to database or
 *     credential failures (never leaks internal DB details).
 */
export function rateLimitResponse(
  result: RateLimitResult,
  corsHeaders: Record<string, string>,
): Response {
  const retryAfter =
    Number.isFinite(result.retryAfter) && result.retryAfter > 0
      ? Math.max(1, Math.ceil(result.retryAfter))
      : DEFAULT_FAIL_CLOSED_RETRY_AFTER_SEC;

  const isUnavailable =
    result.status === 503 ||
    result.reason === "rate_limiter_unavailable" ||
    result.error === "rate_limiter_unavailable";

  const status = isUnavailable ? 503 : 429;
  const error = isUnavailable ? "rate_limiter_unavailable" : "rate_limited";
  const reason: RateLimitDenyReason = isUnavailable
    ? "rate_limiter_unavailable"
    : result.reason === "blocked"
      ? "blocked"
      : "rate_limited";

  return new Response(
    JSON.stringify({
      error,
      reason,
      retry_after: retryAfter,
    }),
    {
      status,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Retry-After": String(retryAfter),
      },
    },
  );
}
