/**
 * trial-pdf — pure, testable handler for guest free-trial story PDF generation.
 *
 * Security invariants (Task 2F-1D-A):
 *   1. Preserves anonymous guest trial accessibility (no mandatory login) while
 *      enforcing `POST` only (preserving `OPTIONS` preflight) and per-IP rate
 *      limiting before parsing or rendering.
 *   2. Enforces strict document processing limits:
 *      - Request body size capped at 8 MiB (both `Content-Length` and actual body).
 *      - Page count capped at `MAX_TRIAL_PAGES` (20).
 *      - Embedded image count capped at `MAX_TRIAL_IMAGES` (10).
 *      - Individual image size capped at `MAX_TRIAL_IMAGE_BYTES` (2.5 MB).
 *      - Total embedded image bytes capped at `MAX_TRIAL_TOTAL_IMAGE_BYTES` (6 MB).
 *      - Per-page text and total document text bounded.
 *   3. Eliminates arbitrary remote image fetching (SSRF):
 *      - Inline `data:` URLs are validated by `parseSafeDataImageUrl`:
 *        strictly restricted to `data:image/(png|jpeg|jpg);base64,...`, checked
 *        for base64 length BEFORE decoding, checked for decoded byte size, and
 *        verified for genuine PNG/JPEG binary magic bytes (`detectImageMagic`)
 *        matching the declared MIME type.
 *      - Remote URLs are validated and fetched exclusively through
 *        `resolveSafeStoryImageBytes` (`_shared/safeImageFetch.ts`) with
 *        `forbidPrivateStorage: true` and `allowRelativeStoragePath: false`
 *        (allowing only inline `data:image/*`, approved public trial buckets
 *        such as `video-thumbnails`, and configured `extraTrustedHosts`),
 *        strictly blocking all private storage buckets (`story-images`, etc.),
 *        private/loopback/link-local/metadata IPs, DNS rebinding, non-HTTPS
 *        schemes, non-443 ports, untrusted hosts, 3xx redirects, non-image
 *        payloads, and timeouts.
 *   4. Unsafe or invalid page images are rejected without embedding unverified
 *      bytes, falling back gracefully to text-only rendering for that page so
 *      legitimate guest trial PDF downloads remain resilient.
 *   5. Redacts internal errors on HTTP 500 and sets `Cache-Control: no-store`.
 */

import {
  extractClientIp as extractTrustedClientIp,
  type ExtractClientIpOptions,
} from "../_shared/rateLimitCore.ts";
import {
  DEFAULT_IMAGE_FETCH_TIMEOUT_MS,
  DEFAULT_MAX_IMAGE_BYTES,
  detectImageMagic,
  parseTrustedImageHosts,
  resolveSafeStoryImageBytes,
  type ImageFetchFailureReason,
  type ResolveSafeImageOptions,
} from "../_shared/safeImageFetch.ts";

export const PUBLIC_TRIAL_IMAGE_BUCKETS: readonly string[] = [
  "video-thumbnails",
];

export const MAX_TRIAL_PAYLOAD_BYTES = 8_388_608; // 8 MiB
export const MAX_TRIAL_PAGES = 20;
export const MAX_TRIAL_IMAGES = 10;
export const MAX_TRIAL_IMAGE_BYTES = DEFAULT_MAX_IMAGE_BYTES; // 2.5 MB per image
export const MAX_TRIAL_TOTAL_IMAGE_BYTES = 6_000_000; // 6 MB total across document
export const MAX_TRIAL_PAGE_TEXT_CHARS = 4_000;
export const MAX_TRIAL_TOTAL_TEXT_CHARS = 40_000;
export const TRIAL_IMAGE_FETCH_TIMEOUT_MS = DEFAULT_IMAGE_FETCH_TIMEOUT_MS;

const DATA_IMAGE_URL_RE =
  /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export type DataImageRejectionReason =
  | "empty_url"
  | "invalid_data_url"
  | "unsupported_data_url_mime"
  | "image_too_large"
  | "empty_body"
  | "invalid_image_signature"
  | "mime_magic_mismatch";

export type TrialImageRejectionReason =
  | DataImageRejectionReason
  | ImageFetchFailureReason;

export type ParseSafeDataImageResult =
  | {
      ok: true;
      bytes: Uint8Array;
      format: "png" | "jpeg";
      contentType: "image/png" | "image/jpeg";
    }
  | {
      ok: false;
      reason: DataImageRejectionReason;
    };

export type ResolveTrialImageResult =
  | {
      ok: true;
      bytes: Uint8Array;
      format: "png" | "jpeg";
      contentType: string;
      source: "data" | "remote";
    }
  | {
      ok: false;
      reason: TrialImageRejectionReason;
    };

export interface TrialPageInput {
  index?: unknown;
  text?: unknown;
  emotionTag?: unknown;
  imageUrl?: unknown;
}

export interface TrialPdfRequest {
  title?: unknown;
  pages?: unknown;
  childName?: unknown;
  selStatement?: unknown;
}

export interface EmbeddedTrialImage {
  bytes: Uint8Array;
  format: "png" | "jpeg";
}

export interface NormalizedTrialPage {
  index: number;
  text: string;
  emotionTag: string | null;
  imageUrl: string | null;
}

export interface TrialPdfRenderArgs {
  title: string;
  childName: string | null;
  selStatement: string | null;
  pages: Array<NormalizedTrialPage & { image: EmbeddedTrialImage | null }>;
}

export interface TrialPdfRateLimitResult {
  allowed: boolean;
  retryAfter?: number;
  reason?: string;
  status?: number;
  error?: string;
}

export interface TrialPdfDeps {
  supabaseUrl?: string;
  extraTrustedImageHosts?: string;
  corsHeaders: Record<string, string>;
  checkRateLimit: (ip: string) => Promise<TrialPdfRateLimitResult>;
  renderPdf: (args: TrialPdfRenderArgs) => Promise<Uint8Array>;
  fetchFn?: typeof fetch;
  resolveDns?: (hostname: string) => Promise<string[]>;
  requirePinnedExternalTransport?: boolean;
  imageTimeoutMs?: number;
  maxImageBytes?: number;
  maxTotalImageBytes?: number;
  proxyIpOptions?: ExtractClientIpOptions;
}

export function extractClientIp(
  req: Request,
  opts?: ExtractClientIpOptions,
): string {
  return extractTrustedClientIp(req, opts);
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    for (let j = 0; j < sub.byteLength; j++) {
      binary += String.fromCharCode(sub[j]);
    }
  }
  return btoa(binary);
}

/**
 * Strictly validates and decodes a `data:image/(png|jpeg|jpg);base64,...` URI.
 * Rejects non-PNG/JPEG data URLs (such as SVG, HTML, or text), enforces byte
 * limits BEFORE and AFTER base64 decoding, and verifies actual PNG/JPEG magic
 * bytes against the declared MIME type.
 */
export function parseSafeDataImageUrl(
  rawUrl: string,
  maxBytes = MAX_TRIAL_IMAGE_BYTES,
): ParseSafeDataImageResult {
  if (typeof rawUrl !== "string") {
    return { ok: false, reason: "empty_url" };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: "empty_url" };
  }
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    return { ok: false, reason: "image_too_large" };
  }

  // Fast pre-regex cap so huge data URLs cannot stall regex or `atob`.
  const maxEncodedChars = Math.ceil((maxBytes * 4) / 3) + 128;
  if (trimmed.length > maxEncodedChars) {
    return { ok: false, reason: "image_too_large" };
  }

  const match = DATA_IMAGE_URL_RE.exec(trimmed);
  if (!match) {
    return { ok: false, reason: "invalid_data_url" };
  }

  const declaredMime = match[1].toLowerCase();
  if (
    declaredMime !== "image/png" &&
    declaredMime !== "image/jpeg" &&
    declaredMime !== "image/jpg"
  ) {
    return { ok: false, reason: "unsupported_data_url_mime" };
  }

  const b64 = match[2].replace(/\s+/g, "");
  if (b64.length === 0) {
    return { ok: false, reason: "empty_body" };
  }
  if (b64.length % 4 !== 0 || !STRICT_BASE64_RE.test(b64)) {
    return { ok: false, reason: "invalid_data_url" };
  }

  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const estimatedBytes = (b64.length * 3) / 4 - padding;
  if (estimatedBytes <= 0) {
    return { ok: false, reason: "empty_body" };
  }
  if (estimatedBytes > maxBytes) {
    return { ok: false, reason: "image_too_large" };
  }

  let binary: string;
  try {
    binary = atob(b64);
  } catch {
    return { ok: false, reason: "invalid_data_url" };
  }

  if (binary.length === 0) {
    return { ok: false, reason: "empty_body" };
  }
  if (binary.length > maxBytes) {
    return { ok: false, reason: "image_too_large" };
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  const format = detectImageMagic(bytes);
  if (!format) {
    return { ok: false, reason: "invalid_image_signature" };
  }

  const expectedFormat = declaredMime === "image/png" ? "png" : "jpeg";
  if (format !== expectedFormat) {
    return { ok: false, reason: "mime_magic_mismatch" };
  }

  return {
    ok: true,
    bytes,
    format,
    contentType: format === "png" ? "image/png" : "image/jpeg",
  };
}

/**
 * Resolves a single trial page's `imageUrl`:
 *   - `data:` URLs are validated in-memory by `parseSafeDataImageUrl` (zero network).
 *   - Remote URLs are validated and fetched exclusively via `resolveSafeStoryImageBytes`
 *     with `forbidPrivateStorage: true` and `allowRelativeStoragePath: false`
 *     against public trial buckets + optional `extraTrustedHosts`.
 */
export async function resolveTrialPageImage(
  rawUrl: string,
  options: ResolveSafeImageOptions = {},
): Promise<ResolveTrialImageResult> {
  if (typeof rawUrl !== "string") {
    return { ok: false, reason: "empty_url" };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: "empty_url" };
  }

  const maxBytes = options.maxBytes ?? MAX_TRIAL_IMAGE_BYTES;

  if (/^data:/i.test(trimmed)) {
    const parsedData = parseSafeDataImageUrl(trimmed, maxBytes);
    if (parsedData.ok === true) {
      return {
        ok: true,
        bytes: parsedData.bytes,
        format: parsedData.format,
        contentType: parsedData.contentType,
        source: "data",
      };
    }
    return {
      ok: false,
      reason:
        parsedData.ok === false ? parsedData.reason : "invalid_data_url",
    };
  }

  const fetched = await resolveSafeStoryImageBytes(trimmed, {
    ...options,
    allowedStorageBuckets:
      options.allowedStorageBuckets ?? PUBLIC_TRIAL_IMAGE_BUCKETS,
    forbidPrivateStorage: true,
    allowRelativeStoragePath: false,
    maxBytes,
  });
  if (fetched.ok === true) {
    return {
      ok: true,
      bytes: fetched.bytes,
      format: fetched.format,
      contentType: fetched.contentType,
      source: "remote",
    };
  }

  return {
    ok: false,
    reason: fetched.ok === false ? fetched.reason : "fetch_failed",
  };
}

export async function handleTrialPdf(
  req: Request,
  deps: TrialPdfDeps,
): Promise<Response> {
  const { corsHeaders } = deps;

  const jsonResp = (
    obj: unknown,
    status: number,
    extraHeaders: Record<string, string> = {},
  ): Response =>
    new Response(JSON.stringify(obj), {
      status,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        ...extraHeaders,
      },
    });

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResp({ error: "method_not_allowed" }, 405);
  }

  const cl = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(cl) && cl > MAX_TRIAL_PAYLOAD_BYTES) {
    return jsonResp({ error: "payload_too_large" }, 413);
  }

  const ip = extractClientIp(req, deps.proxyIpOptions);
  const rl = await deps.checkRateLimit(ip);
  if (!rl.allowed) {
    const retryAfter = rl.retryAfter ?? 60;
    const isUnavailable =
      rl.status === 503 || rl.reason === "rate_limiter_unavailable";
    return jsonResp(
      {
        error: isUnavailable ? "rate_limiter_unavailable" : "rate_limited",
        reason:
          rl.reason ??
          (isUnavailable ? "rate_limiter_unavailable" : "rate_limited"),
        retry_after: retryAfter,
      },
      isUnavailable ? 503 : 429,
      { "Retry-After": String(retryAfter) },
    );
  }

  try {
    const rawText = await req.text();
    if (rawText.length > MAX_TRIAL_PAYLOAD_BYTES) {
      return jsonResp({ error: "payload_too_large" }, 413);
    }

    let raw: TrialPdfRequest = {};
    if (rawText.trim().length > 0) {
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          raw = parsed as TrialPdfRequest;
        }
      } catch {
        raw = {};
      }
    }

    const title =
      typeof raw.title === "string" && raw.title.trim().length > 0
        ? raw.title.trim().slice(0, 200)
        : "My Story";
    const childName =
      typeof raw.childName === "string" && raw.childName.trim().length > 0
        ? raw.childName.trim().slice(0, 80)
        : null;
    const selStatement =
      typeof raw.selStatement === "string" && raw.selStatement.trim().length > 0
        ? raw.selStatement.trim().slice(0, 300)
        : null;

    const rawPages = Array.isArray(raw.pages)
      ? (raw.pages as TrialPageInput[]).slice(0, MAX_TRIAL_PAGES)
      : [];
    if (rawPages.length === 0) {
      return jsonResp({ error: "missing_pages" }, 400);
    }

    let remainingTextBudget = MAX_TRIAL_TOTAL_TEXT_CHARS;
    const normalizedPages: NormalizedTrialPage[] = rawPages.map((p, idx) => {
      const pageObj = (p ?? {}) as TrialPageInput;
      const index =
        typeof pageObj.index === "number" && Number.isFinite(pageObj.index)
          ? Math.max(1, Math.min(999, Math.floor(pageObj.index)))
          : idx + 1;
      const rawPageText =
        typeof pageObj.text === "string" ? pageObj.text : "";
      const allowedChars = Math.max(
        0,
        Math.min(MAX_TRIAL_PAGE_TEXT_CHARS, remainingTextBudget),
      );
      const text = rawPageText.slice(0, allowedChars);
      remainingTextBudget = Math.max(0, remainingTextBudget - text.length);

      const emotionTag =
        typeof pageObj.emotionTag === "string" &&
        pageObj.emotionTag.trim().length > 0
          ? pageObj.emotionTag.trim().slice(0, 20)
          : null;
      const imageUrl =
        typeof pageObj.imageUrl === "string" &&
        pageObj.imageUrl.trim().length > 0
          ? pageObj.imageUrl.trim()
          : null;

      return { index, text, emotionTag, imageUrl };
    });

    const sorted = [...normalizedPages].sort((a, b) => a.index - b.index);

    const imageFetchOpts: ResolveSafeImageOptions = {
      supabaseUrl: deps.supabaseUrl,
      allowedStorageBuckets: PUBLIC_TRIAL_IMAGE_BUCKETS,
      extraTrustedHosts: parseTrustedImageHosts(deps.extraTrustedImageHosts),
      maxBytes: deps.maxImageBytes ?? MAX_TRIAL_IMAGE_BYTES,
      timeoutMs: deps.imageTimeoutMs ?? TRIAL_IMAGE_FETCH_TIMEOUT_MS,
      fetchFn: deps.fetchFn,
      resolveDns: deps.resolveDns,
      requirePinnedExternalTransport: deps.requirePinnedExternalTransport,
      forbidPrivateStorage: true,
      allowRelativeStoragePath: false,
    };

    const maxPerImageBytes = deps.maxImageBytes ?? MAX_TRIAL_IMAGE_BYTES;
    const maxTotalBytes =
      deps.maxTotalImageBytes ?? MAX_TRIAL_TOTAL_IMAGE_BYTES;
    let embeddedCount = 0;
    let totalImageBytes = 0;

    const renderedPages: Array<
      NormalizedTrialPage & { image: EmbeddedTrialImage | null }
    > = [];

    for (const p of sorted) {
      let image: EmbeddedTrialImage | null = null;
      if (
        p.imageUrl &&
        embeddedCount < MAX_TRIAL_IMAGES &&
        totalImageBytes < maxTotalBytes
      ) {
        const remainingBudget = maxTotalBytes - totalImageBytes;
        const perImageLimit = Math.min(maxPerImageBytes, remainingBudget);
        if (perImageLimit > 0) {
          const resolved = await resolveTrialPageImage(p.imageUrl, {
            ...imageFetchOpts,
            maxBytes: perImageLimit,
          });
          if (resolved.ok === true) {
            image = { bytes: resolved.bytes, format: resolved.format };
            embeddedCount++;
            totalImageBytes += resolved.bytes.byteLength;
          }
        }
      }
      renderedPages.push({ ...p, image });
    }

    const pdfBytes = await deps.renderPdf({
      title,
      childName,
      selStatement,
      pages: renderedPages,
    });

    const base64 = encodeBytesToBase64(pdfBytes);

    return jsonResp(
      {
        pdfBase64: base64,
        mimeType: "application/pdf",
        pageCount: renderedPages.length + 1, // cover + pages
        sizeBytes: pdfBytes.byteLength,
      },
      200,
    );
  } catch {
    return jsonResp(
      {
        error: "pdf_failed",
        message: "Could not build PDF — please try again.",
      },
      500,
    );
  }
}
