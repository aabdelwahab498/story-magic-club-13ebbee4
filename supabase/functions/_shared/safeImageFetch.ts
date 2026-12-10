/**
 * Shared SSRF-safe remote image URL validator, DNS-rebinding defense, and
 * authorized Supabase Storage + trusted HTTPS image resolver (Task 2F-1A + MEDIA-01).
 *
 * Pure Web-Standard TypeScript (no Deno-only globals or URL imports) so the
 * exact same defenses execute in Supabase Edge Functions (Deno) and Vitest
 * security suites (Node/jsdom).
 *
 * Defense-in-depth invariants:
 *   - HTTPS only (`http:`, `file:`, `ftp:`, `gopher:`, `data:`, `javascript:` rejected).
 *   - Rejects embedded URL credentials (`user:pass@host`) and non-443 ports.
 *   - Rejects ALL IPv4/IPv6 literals (dotted, shorthand, hex, octal, decimal
 *     integer, bracketed IPv6, IPv4-mapped IPv6), wildcard local DNS aliases,
 *     and private/loopback/local/metadata/internal/single-label hostnames.
 *   - Fail-closed DNS rebinding defense via optional `resolveDns` hook, rejecting
 *     resolution errors, empty record sets, and private/reserved IPs BEFORE fetch.
 *   - Rejects path traversal segments (`..`, `.`, `%2e`, `\`, `%5c`, `%00`).
 *   - Downloads authorized private Storage objects via authenticated server-side
 *     `storage.from(bucket).download(objectPath)` with story/owner association
 *     verified via `_shared/storageUrlCore.ts` (never unauthenticated HTTP GETs).
 *   - Sends ZERO credentials (`credentials: "omit"`, zero auth headers) to any
 *     remote HTTP image target, uses `redirect: "manual"`, rejects 3xx redirects,
 *     enforces timeout, Content-Type, byte budget, and PNG/JPEG magic bytes.
 */

import {
  MAX_STORAGE_REF_LENGTH,
  PRIVATE_STORAGE_BUCKETS,
  resolveVerifiedStoryStorageRef,
  type StorageDeliveryBucketClient,
} from "./storageUrlCore.ts";

export const DEFAULT_MAX_IMAGE_BYTES = 2_500_000;
export const DEFAULT_IMAGE_FETCH_TIMEOUT_MS = 8_000;
export const DEFAULT_ALLOWED_STORAGE_BUCKETS: readonly string[] = [
  "story-images",
];

const MAX_URL_LENGTH = MAX_STORAGE_REF_LENGTH;
const ALLOWED_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/jpg"]);
const STORAGE_OBJECT_PATH_RE =
  /^\/storage\/v1\/object\/(?:public|sign|authenticated)\/([A-Za-z0-9_-]+)\/(.+)$/;
const VALID_PUBLIC_HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const URL_SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const BLOCKED_HOST_EXACT = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.internal",
  "instance-data",
  "instance-data.ec2.internal",
  "localtest.me",
  "lvh.me",
]);

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
  ".lan",
  ".intranet",
  ".corp",
  ".private",
  ".arpa",
  ".nip.io",
  ".sslip.io",
  ".xip.io",
  ".localtest.me",
  ".lvh.me",
];

export type ImageUrlRejectionReason =
  | "empty_url"
  | "invalid_url"
  | "unsupported_url_scheme"
  | "embedded_credentials_not_allowed"
  | "non_standard_port_blocked"
  | "private_or_ip_host_blocked"
  | "dns_rebinding_blocked"
  | "path_traversal_blocked"
  | "untrusted_storage_path"
  | "untrusted_storage_bucket"
  | "untrusted_image_host"
  | "cross_user_storage_object_blocked"
  | "unowned_or_unassociated_media"
  | "private_storage_forbidden"
  | "connection_target_unpinned";

export type ImageFetchFailureReason =
  | ImageUrlRejectionReason
  | "unsafe_redirect"
  | "http_error"
  | "unsupported_content_type"
  | "image_too_large"
  | "empty_body"
  | "invalid_image_signature"
  | "fetch_timeout"
  | "fetch_failed"
  | "storage_download_failed"
  | "storage_download_unavailable";

export interface SafeImageFetchOptions {
  supabaseUrl?: string;
  allowedStorageBuckets?: readonly string[];
  extraTrustedHosts?: readonly string[];
  maxBytes?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  resolveDns?: (hostname: string) => Promise<string[]>;
  /**
   * When true (set by Edge entrypoints running standard Web `fetch`), fails closed
   * for third-party external CDN hosts (`extraTrustedHosts`) unless an explicit
   * IP-pinned transport (`pinnedFetch`) is supplied.
   */
  requirePinnedExternalTransport?: boolean;
  pinnedFetch?: typeof fetch;
}

export interface ResolveSafeImageOptions extends SafeImageFetchOptions {
  storage?: StorageDeliveryBucketClient;
  storyOwnerId?: string;
  storyId?: string;
  defaultStorageBucket?: string;
  allowRelativeStoragePath?: boolean;
  allowBucketPrefixedPath?: boolean;
  associatedWithVerifiedStoryRecord?: boolean;
  trustedStoryRefs?: ReadonlySet<string>;
  /** Set true on unauthenticated guest endpoints (e.g. `trial-pdf`). */
  forbidPrivateStorage?: boolean;
}

export type ValidateImageUrlResult =
  | { ok: true; url: URL }
  | { ok: false; reason: ImageUrlRejectionReason };

export type FetchSafeImageResult =
  | {
      ok: true;
      bytes: Uint8Array;
      format: "png" | "jpeg";
      contentType: string;
      source?: "storage" | "remote";
      bucket?: string;
      objectPath?: string;
    }
  | {
      ok: false;
      reason: ImageFetchFailureReason;
      status?: number;
    };

function isNumericIpv4Label(label: string): boolean {
  if (!label) return false;
  if (/^\d+$/.test(label)) return true;
  if (/^0x[0-9a-f]+$/i.test(label)) return true;
  return false;
}

function parseStrictIpv4Octets(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    octets.push(n);
  }
  return octets;
}

function isPrivateOrReservedIpv4Octets(o: number[]): boolean {
  const [a, b, c] = o;
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function parseIpv6Hextets(rawIp: string): number[] | null {
  const withoutZone = rawIp.split("%")[0].toLowerCase();
  if (!withoutZone) return null;

  let working = withoutZone;
  const lastColon = working.lastIndexOf(":");
  if (lastColon === -1) return null;
  const tail = working.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = parseStrictIpv4Octets(tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const dblParts = working.split("::");
  if (dblParts.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(":");
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };

  if (dblParts.length === 2) {
    const left = parsePart(dblParts[0]);
    const right = parsePart(dblParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  const full = parsePart(working);
  if (!full || full.length !== 8) return null;
  return full;
}

/**
 * Returns `true` if `rawIp` parses as a private, loopback, link-local,
 * metadata, CGNAT, multicast, reserved, or malformed/unrecognized IP literal.
 */
export function isPrivateOrReservedIpAddress(rawIp: string): boolean {
  if (typeof rawIp !== "string") return true;
  const cleaned = rawIp.trim().replace(/^\[/, "").replace(/\]$/, "");
  if (!cleaned) return true;

  if (!cleaned.includes(":")) {
    const octets = parseStrictIpv4Octets(cleaned);
    if (!octets) return true;
    return isPrivateOrReservedIpv4Octets(octets);
  }

  const hextets = parseIpv6Hextets(cleaned);
  if (!hextets) return true;

  // ::/128 (unspecified) or ::1/128 (loopback)
  const allZeroPrefix = hextets.slice(0, 7).every((h) => h === 0);
  if (allZeroPrefix && (hextets[7] === 0 || hextets[7] === 1)) return true;

  // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96
  const isV4Mapped =
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    (hextets[5] === 0xffff || hextets[5] === 0);
  if (isV4Mapped) {
    const octets = [
      (hextets[6] >> 8) & 0xff,
      hextets[6] & 0xff,
      (hextets[7] >> 8) & 0xff,
      hextets[7] & 0xff,
    ];
    return isPrivateOrReservedIpv4Octets(octets);
  }

  // NAT64 64:ff9b::/96 & 64:ff9b:1::/48
  if (hextets[0] === 0x0064 && hextets[1] === 0xff9b) {
    return true;
  }

  // fc00::/7 Unique Local IPv6
  if ((hextets[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 Link-Local & fec0::/10 Site-Local
  if ((hextets[0] & 0xffc0) === 0xfe80 || (hextets[0] & 0xffc0) === 0xfec0) {
    return true;
  }
  // ff00::/8 Multicast
  if ((hextets[0] & 0xff00) === 0xff00) return true;
  // 2001:db8::/32 Documentation
  if (hextets[0] === 0x2001 && hextets[1] === 0x0db8) return true;

  return false;
}

/**
 * Returns `true` if `rawHost` is an IP literal (IPv4 dotted/shorthand/hex/octal/
 * integer or IPv6), loopback/private/local/metadata hostname, DNS-alias domain,
 * or non-FQDN label.
 */
export function isPrivateOrIpHost(rawHost: string): boolean {
  const cleaned = rawHost
    .trim()
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .replace(/\.+$/, "");

  if (!cleaned) return true;

  // Block ALL IPv6 literals (including ::1, fe80::, fc00::, ::ffff:169.254.169.254).
  if (cleaned.includes(":")) return true;

  // Block explicit local/metadata names and internal/wildcard DNS suffixes.
  if (BLOCKED_HOST_EXACT.has(cleaned)) return true;
  for (const suffix of BLOCKED_HOST_SUFFIXES) {
    if (cleaned.endsWith(suffix)) return true;
  }

  // Block single-label hosts (no dot) and integer/hex/octal IPv4 encodings.
  const labels = cleaned.split(".");
  if (labels.length < 2) return true;

  // Block dotted IPv4 literals in decimal, octal, hex, or shorthand forms.
  if (labels.every((l) => isNumericIpv4Label(l))) return true;

  const octets = parseStrictIpv4Octets(cleaned);
  if (octets) return true;

  // No valid public DNS TLD is purely numeric or hex-prefixed.
  const tld = labels[labels.length - 1];
  if (isNumericIpv4Label(tld)) return true;

  return false;
}

/**
 * Resolves `hostname` via an injected DNS resolver (or `Deno.resolveDns` in Deno
 * Edge Runtime) and fails closed on unavailability, empty record sets, lookup
 * errors, or ANY resolved private, loopback, metadata, or reserved IP.
 */
export async function verifyPublicHostnameDns(
  hostname: string,
  resolveDns?: (hostname: string) => Promise<string[]>,
): Promise<{ ok: true } | { ok: false; reason: "dns_rebinding_blocked" }> {
  let effectiveResolve = resolveDns;
  if (!effectiveResolve) {
    const runtimeDeno = (
      globalThis as {
        Deno?: {
          resolveDns?: (
            query: string,
            recordType: "A" | "AAAA",
          ) => Promise<string[]>;
        };
      }
    ).Deno;
    if (runtimeDeno !== undefined) {
      effectiveResolve = async (host: string): Promise<string[]> => {
        if (typeof runtimeDeno.resolveDns !== "function") {
          throw new Error("dns_resolver_unavailable");
        }
        const results = await Promise.allSettled([
          runtimeDeno.resolveDns(host, "A"),
          runtimeDeno.resolveDns(host, "AAAA"),
        ]);
        const ips = new Set<string>();
        let anyFulfilled = false;
        for (const r of results) {
          if (r.status === "fulfilled" && Array.isArray(r.value)) {
            anyFulfilled = true;
            for (const ip of r.value) {
              if (typeof ip === "string" && ip.trim().length > 0) {
                ips.add(ip.trim());
              }
            }
          }
        }
        if (!anyFulfilled) {
          throw new Error("dns_lookup_failed");
        }
        return Array.from(ips);
      };
    }
  }
  if (!effectiveResolve) return { ok: true };
  try {
    const ips = await effectiveResolve(hostname);
    if (!Array.isArray(ips) || ips.length === 0) {
      return { ok: false, reason: "dns_rebinding_blocked" };
    }
    for (const ip of ips) {
      if (isPrivateOrReservedIpAddress(ip)) {
        return { ok: false, reason: "dns_rebinding_blocked" };
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "dns_rebinding_blocked" };
  }
}

/**
 * Parses a comma- or whitespace-separated allowlist of additional trusted HTTPS
 * hostnames (e.g., `PDF_TRUSTED_IMAGE_HOSTS`). Silently drops malformed entries,
 * URLs with paths/ports, and any private/local/IP hostnames.
 */
export function parseTrustedImageHosts(raw?: string | null): string[] {
  if (!raw || typeof raw !== "string") return [];
  const hosts = new Set<string>();
  for (const part of raw.split(/[\s,]+/)) {
    const candidate = part.trim().toLowerCase().replace(/\.+$/, "");
    if (!candidate) continue;
    if (!VALID_PUBLIC_HOST_RE.test(candidate)) continue;
    if (isPrivateOrIpHost(candidate)) continue;
    hosts.add(candidate);
  }
  return Array.from(hosts);
}

function extractRawPathFromHttpsUrl(rawHttpsUrl: string): string {
  const withoutScheme = rawHttpsUrl.replace(/^https:\/\//i, "");
  const pathStart = withoutScheme.search(/[/?#]/);
  if (pathStart === -1) return "/";
  const afterHost = withoutScheme.slice(pathStart);
  const queryOrHash = afterHost.search(/[?#]/);
  const rawPath =
    queryOrHash === -1 ? afterHost : afterHost.slice(0, queryOrHash);
  return rawPath || "/";
}

function hasPathTraversal(pathname: string): boolean {
  if (!pathname) return true;
  if (
    pathname.includes("\\") ||
    pathname.includes("\0") ||
    /%00|%5c|%2e/i.test(pathname)
  ) {
    return true;
  }
  const rawSegments = pathname.split("/");
  for (const seg of rawSegments) {
    if (seg === "." || seg === "..") return true;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  if (decoded.includes("\\") || decoded.includes("\0")) return true;
  const decodedSegments = decoded.split("/");
  for (const seg of decodedSegments) {
    if (seg === "." || seg === "..") return true;
  }
  return false;
}

export function parseTrustedSupabaseOrigin(supabaseUrl?: string): string | null {
  if (!supabaseUrl || typeof supabaseUrl !== "string") return null;
  try {
    const u = new URL(supabaseUrl.trim());
    if (u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    if (u.port !== "" && u.port !== "443") return null;
    if (isPrivateOrIpHost(u.hostname)) return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Validates that `rawUrl` points to an explicitly trusted public HTTPS image
 * location and is safe from SSRF, path traversal, and non-storage API pivots.
 */
export function validateTrustedImageUrl(
  rawUrl: string,
  options: SafeImageFetchOptions = {},
): ValidateImageUrlResult {
  if (typeof rawUrl !== "string") {
    return { ok: false, reason: "empty_url" };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: "empty_url" };
  }
  if (
    trimmed.length > MAX_URL_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return { ok: false, reason: "invalid_url" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "unsupported_url_scheme" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "embedded_credentials_not_allowed" };
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    return { ok: false, reason: "non_standard_port_blocked" };
  }

  const normalizedHost = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (isPrivateOrIpHost(normalizedHost)) {
    return { ok: false, reason: "private_or_ip_host_blocked" };
  }
  const rawPath = extractRawPathFromHttpsUrl(trimmed);
  if (hasPathTraversal(rawPath) || hasPathTraversal(parsed.pathname)) {
    return { ok: false, reason: "path_traversal_blocked" };
  }

  // 1. Project Supabase Storage allowlist (strictly scoped to storage object paths + allowed buckets).
  const supabaseOrigin = parseTrustedSupabaseOrigin(options.supabaseUrl);
  if (supabaseOrigin && parsed.origin.toLowerCase() === supabaseOrigin) {
    const match = STORAGE_OBJECT_PATH_RE.exec(parsed.pathname);
    if (!match) {
      return { ok: false, reason: "untrusted_storage_path" };
    }
    const bucket = match[1];
    const objectKey = match[2];
    if (!objectKey || objectKey.replace(/\//g, "").length === 0) {
      return { ok: false, reason: "untrusted_storage_path" };
    }
    const allowedBuckets = new Set(
      options.allowedStorageBuckets ?? DEFAULT_ALLOWED_STORAGE_BUCKETS,
    );
    if (!allowedBuckets.has(bucket)) {
      return { ok: false, reason: "untrusted_storage_bucket" };
    }
    return { ok: true, url: parsed };
  }

  // 2. Explicit extra trusted public image hosts (e.g. CDN configured via env).
  const extraHosts = new Set<string>();
  for (const h of options.extraTrustedHosts ?? []) {
    const clean = String(h).trim().toLowerCase().replace(/\.+$/, "");
    if (clean && VALID_PUBLIC_HOST_RE.test(clean) && !isPrivateOrIpHost(clean)) {
      extraHosts.add(clean);
    }
  }
  if (extraHosts.has(normalizedHost)) {
    return { ok: true, url: parsed };
  }

  return { ok: false, reason: "untrusted_image_host" };
}

/** Detects PNG or JPEG magic bytes from the raw binary header. */
export function detectImageMagic(bytes: Uint8Array): "png" | "jpeg" | null {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "jpeg";
  }
  return null;
}

async function readBoundedBody(
  res: Response,
  maxBytes: number,
): Promise<
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "image_too_large" | "empty_body" }
> {
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return { ok: false, reason: "image_too_large" };
        }
        chunks.push(value);
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }
    if (total === 0) {
      return { ok: false, reason: "empty_body" };
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, bytes: merged };
  }

  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength === 0) {
    return { ok: false, reason: "empty_body" };
  }
  if (buf.byteLength > maxBytes) {
    return { ok: false, reason: "image_too_large" };
  }
  return { ok: true, bytes: buf };
}

/**
 * Fetches an image only after strict SSRF + optional DNS-rebinding validation,
 * sending zero credentials (`credentials: "omit"`), blocking redirects, enforcing
 * a timeout, validating `Content-Type`, capping streamed bytes, and confirming
 * PNG/JPEG magic bytes.
 */
export async function fetchSafeImageBytes(
  rawUrl: string,
  options: SafeImageFetchOptions = {},
): Promise<FetchSafeImageResult> {
  const checked = validateTrustedImageUrl(rawUrl, options);
  if (checked.ok === false) {
    return { ok: false, reason: checked.reason };
  }

  const supabaseOrigin = parseTrustedSupabaseOrigin(options.supabaseUrl);
  const isExternalThirdPartyHost =
    !supabaseOrigin || checked.url.origin.toLowerCase() !== supabaseOrigin;
  if (
    isExternalThirdPartyHost &&
    options.requirePinnedExternalTransport === true &&
    !options.pinnedFetch
  ) {
    return { ok: false, reason: "connection_target_unpinned" };
  }

  const dnsCheck = await verifyPublicHostnameDns(
    checked.url.hostname,
    options.resolveDns,
  );
  if (dnsCheck.ok === false) {
    return { ok: false, reason: dnsCheck.reason };
  }

  const maxBytes = options.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    return { ok: false, reason: "image_too_large" };
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_FETCH_TIMEOUT_MS;
  const fetchFn = options.pinnedFetch ?? options.fetchFn ?? fetch;

  const ctrl = new AbortController();
  const timer: ReturnType<typeof setTimeout> = setTimeout(
    () => ctrl.abort(),
    timeoutMs,
  );

  try {
    const res = await fetchFn(checked.url.toString(), {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      signal: ctrl.signal,
    });

    // Block ALL redirects so trusted origins cannot bounce to private/metadata IPs.
    if (
      res.type === "opaqueredirect" ||
      (res.status >= 300 && res.status < 400) ||
      res.headers.has("location")
    ) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, reason: "unsafe_redirect", status: res.status };
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, reason: "http_error", status: res.status };
    }

    const rawCt = res.headers.get("content-type") ?? "";
    const mime = rawCt.split(";")[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_MIME.has(mime)) {
      await res.body?.cancel().catch(() => {});
      return {
        ok: false,
        reason: "unsupported_content_type",
        status: res.status,
      };
    }

    const declaredLengthRaw = res.headers.get("content-length");
    if (declaredLengthRaw !== null && declaredLengthRaw.trim() !== "") {
      const declaredLength = Number(declaredLengthRaw);
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, reason: "image_too_large" };
      }
    }

    const bodyResult = await readBoundedBody(res, maxBytes);
    if (bodyResult.ok === false) {
      return { ok: false, reason: bodyResult.reason };
    }

    const format = detectImageMagic(bodyResult.bytes);
    if (!format) {
      return { ok: false, reason: "invalid_image_signature" };
    }

    return {
      ok: true,
      bytes: bodyResult.bytes,
      format,
      contentType: mime,
      source: "remote",
    };
  } catch (err) {
    if (
      ctrl.signal.aborted ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      return { ok: false, reason: "fetch_timeout" };
    }
    return { ok: false, reason: "fetch_failed" };
  } finally {
    clearTimeout(timer);
  }
}

async function readStorageBlobImage(
  storage: StorageDeliveryBucketClient,
  bucket: string,
  objectPath: string,
  maxBytes: number,
): Promise<FetchSafeImageResult> {
  const bucketClient = storage.from(bucket);
  if (typeof bucketClient?.download !== "function") {
    return { ok: false, reason: "storage_download_unavailable" };
  }

  let dl: Blob | null = null;
  try {
    const res = await bucketClient.download(objectPath);
    if (res?.error || !res?.data) {
      return { ok: false, reason: "storage_download_failed" };
    }
    dl = res.data;
  } catch {
    return { ok: false, reason: "storage_download_failed" };
  }

  if (typeof dl.size === "number") {
    if (dl.size <= 0) {
      return { ok: false, reason: "empty_body" };
    }
    if (dl.size > maxBytes) {
      return { ok: false, reason: "image_too_large" };
    }
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await dl.arrayBuffer());
  } catch {
    return { ok: false, reason: "storage_download_failed" };
  }

  if (bytes.byteLength === 0) {
    return { ok: false, reason: "empty_body" };
  }
  if (bytes.byteLength > maxBytes) {
    return { ok: false, reason: "image_too_large" };
  }

  const format = detectImageMagic(bytes);
  if (!format) {
    return { ok: false, reason: "invalid_image_signature" };
  }

  return {
    ok: true,
    bytes,
    format,
    contentType: format === "png" ? "image/png" : "image/jpeg",
    source: "storage",
    bucket,
    objectPath,
  };
}

/**
 * Pre-validates an image reference for a story context (authenticated exporter)
 * or guest context (`forbidPrivateStorage: true`), returning `{ ok: true }`
 * when it is either an authorized storage object or an allowed HTTPS URL.
 */
export function prevalidateStoryImageRef(
  rawRef: string,
  options: ResolveSafeImageOptions,
): { ok: true; kind: "storage" | "remote" } | { ok: false; reason: ImageUrlRejectionReason } {
  if (typeof rawRef !== "string") {
    return { ok: false, reason: "empty_url" };
  }
  const trimmed = rawRef.trim();
  if (!trimmed) {
    return { ok: false, reason: "empty_url" };
  }
  if (
    trimmed.length > MAX_URL_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return { ok: false, reason: "invalid_url" };
  }

  const isSchemeOrProtocolRelative =
    URL_SCHEME_PREFIX_RE.test(trimmed) || trimmed.startsWith("//");

  if (!isSchemeOrProtocolRelative) {
    if (options.forbidPrivateStorage || !options.allowRelativeStoragePath) {
      return { ok: false, reason: "private_storage_forbidden" };
    }
    if (!options.storyOwnerId) {
      return { ok: false, reason: "unowned_or_unassociated_media" };
    }
    const allowedBuckets = new Set(
      options.allowedStorageBuckets ?? DEFAULT_ALLOWED_STORAGE_BUCKETS,
    );
    const verified = resolveVerifiedStoryStorageRef(trimmed, {
      allowedBuckets,
      defaultBucket: options.defaultStorageBucket ?? "story-images",
      expectedOrigin: options.supabaseUrl,
      storyOwnerId: options.storyOwnerId,
      storyId: options.storyId,
      allowBucketPrefixedPath: options.allowBucketPrefixedPath ?? true,
      associatedWithVerifiedStoryRecord: options.associatedWithVerifiedStoryRecord,
      trustedStoryRefs: options.trustedStoryRefs,
    });
    if (!verified.ok) {
      return {
        ok: false,
        reason:
          (verified.reason as ImageUrlRejectionReason | undefined) ??
          "untrusted_storage_path",
      };
    }
    return { ok: true, kind: "storage" };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "unsupported_url_scheme" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "embedded_credentials_not_allowed" };
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    return { ok: false, reason: "non_standard_port_blocked" };
  }
  const normalizedHost = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (isPrivateOrIpHost(normalizedHost)) {
    return { ok: false, reason: "private_or_ip_host_blocked" };
  }
  const rawPath = extractRawPathFromHttpsUrl(trimmed);
  if (hasPathTraversal(rawPath) || hasPathTraversal(parsed.pathname)) {
    return { ok: false, reason: "path_traversal_blocked" };
  }

  const supabaseOrigin = parseTrustedSupabaseOrigin(options.supabaseUrl);
  if (supabaseOrigin && parsed.origin.toLowerCase() === supabaseOrigin) {
    const allowedBuckets = new Set(
      options.allowedStorageBuckets ?? DEFAULT_ALLOWED_STORAGE_BUCKETS,
    );
    if (options.forbidPrivateStorage) {
      const m = STORAGE_OBJECT_PATH_RE.exec(parsed.pathname);
      if (!m) return { ok: false, reason: "untrusted_storage_path" };
      const bucket = m[1];
      if (PRIVATE_STORAGE_BUCKETS.has(bucket) || !allowedBuckets.has(bucket)) {
        return { ok: false, reason: "untrusted_storage_bucket" };
      }
      const checkedGuest = validateTrustedImageUrl(trimmed, options);
      if (checkedGuest.ok === false) {
        return { ok: false, reason: checkedGuest.reason };
      }
      return { ok: true, kind: "remote" };
    }

    if (options.storyOwnerId) {
      const verified = resolveVerifiedStoryStorageRef(trimmed, {
        allowedBuckets,
        defaultBucket: options.defaultStorageBucket ?? "story-images",
        expectedOrigin: options.supabaseUrl,
        storyOwnerId: options.storyOwnerId,
        storyId: options.storyId,
        associatedWithVerifiedStoryRecord: options.associatedWithVerifiedStoryRecord,
        trustedStoryRefs: options.trustedStoryRefs,
      });
      if (!verified.ok) {
        return {
          ok: false,
          reason:
            (verified.reason as ImageUrlRejectionReason | undefined) ??
            "untrusted_storage_path",
        };
      }
      return { ok: true, kind: "storage" };
    }

    const urlOnly = validateTrustedImageUrl(trimmed, options);
    if (urlOnly.ok === false) {
      return { ok: false, reason: urlOnly.reason };
    }
    return { ok: true, kind: "storage" };
  }

  const externalCheck = validateTrustedImageUrl(trimmed, options);
  if (externalCheck.ok === false) {
    return { ok: false, reason: externalCheck.reason };
  }
  if (options.requirePinnedExternalTransport === true && !options.pinnedFetch) {
    return { ok: false, reason: "connection_target_unpinned" };
  }
  return { ok: true, kind: "remote" };
}

/**
 * Resolves story image bytes safely:
 *   - Authorized Supabase Storage objects (relative path, `/object/public/`,
 *     `/object/sign/`, or DB-associated legacy paths) are downloaded directly
 *     via server-side `storage.from(bucket).download(objectPath)` whenever `.download`
 *     is present (never failing on private buckets or expired signed URLs).
 *   - Approved public hosts (`extraTrustedHosts`, or mock-HTTP unit tests when
 *     `storage.from(bucket).download` is not supplied) are fetched via SSRF-,
 *     DNS-rebinding-, redirect-, and magic-byte-validated `fetchSafeImageBytes`.
 */
export async function resolveSafeStoryImageBytes(
  rawRef: string,
  options: ResolveSafeImageOptions = {},
): Promise<FetchSafeImageResult> {
  const pre = prevalidateStoryImageRef(rawRef, options);
  if (pre.ok === false) {
    return { ok: false, reason: pre.reason };
  }

  const trimmed = rawRef.trim();
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    return { ok: false, reason: "image_too_large" };
  }

  if (pre.kind === "storage" && !options.forbidPrivateStorage) {
    const allowedBuckets = new Set(
      options.allowedStorageBuckets ?? DEFAULT_ALLOWED_STORAGE_BUCKETS,
    );
    const verified = options.storyOwnerId
      ? resolveVerifiedStoryStorageRef(trimmed, {
          allowedBuckets,
          defaultBucket: options.defaultStorageBucket ?? "story-images",
          expectedOrigin: options.supabaseUrl,
          storyOwnerId: options.storyOwnerId,
          storyId: options.storyId,
          allowBucketPrefixedPath: options.allowBucketPrefixedPath ?? true,
          associatedWithVerifiedStoryRecord:
            options.associatedWithVerifiedStoryRecord,
          trustedStoryRefs: options.trustedStoryRefs,
        })
      : null;

    if (verified && !verified.ok) {
      return {
        ok: false,
        reason:
          (verified.reason as ImageFetchFailureReason | undefined) ??
          "untrusted_storage_path",
      };
    }

    const targetBucket =
      verified?.bucket ?? options.defaultStorageBucket ?? "story-images";
    const targetPath = verified?.objectPath;

    if (verified?.isUrl && options.resolveDns) {
      const parsed = new URL(trimmed);
      const dnsCheck = await verifyPublicHostnameDns(
        parsed.hostname,
        options.resolveDns,
      );
      if (dnsCheck.ok === false) {
        return { ok: false, reason: dnsCheck.reason };
      }
    }

    const bucketClient = options.storage?.from(targetBucket);
    if (options.storage && typeof bucketClient?.download === "function" && targetPath) {
      return await readStorageBlobImage(
        options.storage,
        targetBucket,
        targetPath,
        maxBytes,
      );
    }

    // Relative paths MUST NEVER fall back to HTTP fetch.
    if (!verified?.isUrl && !URL_SCHEME_PREFIX_RE.test(trimmed)) {
      return { ok: false, reason: "storage_download_unavailable" };
    }
  }

  return await fetchSafeImageBytes(trimmed, options);
}
