/**
 * Pure Web-Standard Storage path, ownership/association validation, and
 * signed-URL delivery resolution core (Task 2F-1D-F + Package MEDIA-01).
 *
 * Aligns with production bucket classification (13 private buckets, 2 public)
 * and resolves stored references across relative object paths, `/object/public/`,
 * `/object/sign/`, `/object/authenticated/`, and verified DB-associated legacy
 * historical paths without relying solely on user-ID path prefixes when trusted
 * DB records establish ownership.
 */

// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c|%00/i;
const SAFE_BUCKET_RE = /^[a-z0-9][a-z0-9_-]{1,62}$/;
const SAFE_OWNER_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_OBJECT_SEGMENT_RE = /^[A-Za-z0-9._\-\u0600-\u06FF]{1,180}$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEST_OR_LEGACY_USER_ID_RE =
  /^(?:user|usr|acct|victim)[-_][A-Za-z0-9_-]{1,}$/i;
const URL_SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** Production private buckets (public = false). */
export const PRIVATE_STORAGE_BUCKETS: ReadonlySet<string> = new Set([
  "story-images",
  "story-audio",
  "story-pdfs",
  "story-exports",
  "story-epubs",
  "story-bundles",
  "user-backups",
  "drawing-entries",
  "payment-proofs",
  "temp-uploads",
  "user-files",
  "video-uploads",
  "database_export_28_09_26",
]);

/** Production public buckets (public = true). */
export const PUBLIC_STORAGE_BUCKETS: ReadonlySet<string> = new Set([
  "story-music",
  "video-thumbnails",
]);

/** Personalized child-media buckets governed by private storage controls. */
export const CHILD_MEDIA_BUCKETS: ReadonlySet<string> = new Set([
  "story-pdfs",
  "story-images",
  "story-audio",
]);

export const DEFAULT_SIGNED_URL_TTL_SEC = 3600;
export const MAX_STORAGE_REF_LENGTH = 2048;

export interface ParsedStorageRef {
  ok: boolean;
  bucket?: string;
  objectPath?: string;
  isUrl?: boolean;
  reason?: string;
}

/** Returns true when `segment` has the shape of a user identifier (UUID or `user-*`). */
export function looksLikeUserIdentifier(segment: string): boolean {
  const s = segment.trim();
  return UUID_RE.test(s) || TEST_OR_LEGACY_USER_ID_RE.test(s);
}

/** Returns true when `segment` has the shape of a UUID resource/story/user ID. */
export function looksLikeUuid(segment: string): boolean {
  return UUID_RE.test(segment.trim());
}

/** Validates a relative storage object path (zero traversal, zero leading slash). */
export function isSafeStorageObjectPath(
  objectPath: unknown,
  expectedOwnerId?: string,
  opts: { allowSingleSegment?: boolean } = {},
): objectPath is string {
  if (typeof objectPath !== "string") return false;
  const trimmed = objectPath.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return false;
  if (
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    CONTROL_CHAR_RE.test(trimmed) ||
    ENCODED_TRAVERSAL_RE.test(trimmed)
  ) {
    return false;
  }

  const segments = trimmed.split("/");
  const minSegments = opts.allowSingleSegment ? 1 : 2;
  if (segments.length < minSegments || segments.length > 6) return false;
  for (const seg of segments) {
    if (
      seg.length === 0 ||
      seg === "." ||
      seg === ".." ||
      !SAFE_OBJECT_SEGMENT_RE.test(seg)
    ) {
      return false;
    }
  }

  if (expectedOwnerId !== undefined) {
    if (!SAFE_OWNER_RE.test(expectedOwnerId)) return false;
    if (segments[0].toLowerCase() !== expectedOwnerId.toLowerCase()) {
      return false;
    }
  }
  return true;
}

function hasRawTraversal(raw: string): boolean {
  if (
    raw.includes("\\") ||
    raw.includes("\0") ||
    CONTROL_CHAR_RE.test(raw) ||
    ENCODED_TRAVERSAL_RE.test(raw)
  ) {
    return true;
  }
  const withoutOrigin = raw.replace(/^https?:\/\/[^/?#]+/i, "");
  const pathOnly = withoutOrigin.split(/[?#]/)[0] ?? "";
  for (const seg of pathOnly.split("/")) {
    if (seg === "." || seg === "..") return true;
  }
  return false;
}

/**
 * Extracts a validated `(bucket, objectPath)` from either a Supabase Storage
 * URL (public/sign/authenticated) or a relative path paired with `defaultBucket`
 * (or optional leading `<bucket>/` prefix when `allowBucketPrefixedPath` is true).
 */
export function parseStorageObjectRef(
  rawUrlOrPath: unknown,
  allowedBuckets: ReadonlySet<string>,
  opts: {
    defaultBucket?: string;
    expectedOwnerId?: string;
    expectedOrigin?: string;
    allowBucketPrefixedPath?: boolean;
    allowSingleSegment?: boolean;
  } = {},
): ParsedStorageRef {
  if (typeof rawUrlOrPath !== "string" || rawUrlOrPath.trim().length === 0) {
    return { ok: false, reason: "empty_ref" };
  }
  const value = rawUrlOrPath.trim();
  if (value.length > MAX_STORAGE_REF_LENGTH || CONTROL_CHAR_RE.test(value)) {
    return { ok: false, reason: "invalid_ref" };
  }

  // Case 1: Full URL or scheme-prefixed string
  if (URL_SCHEME_PREFIX_RE.test(value) || value.startsWith("//")) {
    let parsed: URL;
    try {
      parsed = new URL(value);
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
    if (opts.expectedOrigin) {
      try {
        const expected = new URL(opts.expectedOrigin);
        if (parsed.origin.toLowerCase() !== expected.origin.toLowerCase()) {
          return { ok: false, reason: "origin_mismatch" };
        }
      } catch {
        return { ok: false, reason: "invalid_expected_origin" };
      }
    }
    if (hasRawTraversal(value) || hasRawTraversal(parsed.pathname)) {
      return { ok: false, reason: "path_traversal_blocked" };
    }
    const match =
      /^\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/.exec(
        parsed.pathname,
      );
    if (!match) {
      return { ok: false, reason: "not_storage_object_url" };
    }
    const bucket = match[1];
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(match[2]);
    } catch {
      return { ok: false, reason: "invalid_encoding" };
    }
    if (!SAFE_BUCKET_RE.test(bucket) || !allowedBuckets.has(bucket)) {
      return { ok: false, reason: "bucket_not_allowed" };
    }
    if (
      !isSafeStorageObjectPath(decodedPath, opts.expectedOwnerId, {
        allowSingleSegment: opts.allowSingleSegment,
      })
    ) {
      return { ok: false, reason: "unsafe_or_unowned_path" };
    }
    return { ok: true, bucket, objectPath: decodedPath };
  }

  // Case 2: Relative object path
  if (hasRawTraversal(value)) {
    return { ok: false, reason: "path_traversal_blocked" };
  }
  if (value.startsWith("/") || value.includes("?") || value.includes("#")) {
    return { ok: false, reason: "path_traversal_blocked" };
  }

  let bucket = opts.defaultBucket ?? "";
  let objectPath = value;

  if (opts.allowBucketPrefixedPath) {
    const firstSlash = value.indexOf("/");
    if (firstSlash > 0 && firstSlash < value.length - 1) {
      const firstSeg = value.slice(0, firstSlash);
      const rest = value.slice(firstSlash + 1);
      const isKnownBucket =
        allowedBuckets.has(firstSeg) ||
        PRIVATE_STORAGE_BUCKETS.has(firstSeg) ||
        PUBLIC_STORAGE_BUCKETS.has(firstSeg) ||
        firstSeg === "pdf_exports";
      if (isKnownBucket) {
        bucket = firstSeg;
        objectPath = rest;
      }
    }
  }

  if (!SAFE_BUCKET_RE.test(bucket) || !allowedBuckets.has(bucket)) {
    return { ok: false, reason: "bucket_not_allowed" };
  }
  if (
    !isSafeStorageObjectPath(objectPath, opts.expectedOwnerId, {
      allowSingleSegment: opts.allowSingleSegment,
    })
  ) {
    return { ok: false, reason: "unsafe_or_unowned_path" };
  }
  return { ok: true, bucket, objectPath };
}

export interface VerifyStoryStorageRefOptions {
  allowedBuckets: ReadonlySet<string>;
  defaultBucket: string;
  expectedOrigin?: string;
  storyOwnerId: string;
  storyId?: string;
  allowBucketPrefixedPath?: boolean;
  /**
   * Set true ONLY when `rawRef` was read directly from a database record already
   * ownership-verified for `(storyId, storyOwnerId)`. Enables legacy paths
   * without a leading user-ID prefix (while still rejecting foreign user IDs).
   */
  associatedWithVerifiedStoryRecord?: boolean;
  /**
   * Optional exact DB-verified references for this story so a client-submitted
   * legacy DB reference can match a verified record without relaxing client
   * input rules for arbitrary paths.
   */
  trustedStoryRefs?: ReadonlySet<string>;
  /** Allow historical `pdf_exports/${storyId}/...` scoped paths. */
  allowStoryIdScopedBucket?: string;
  allowedExtensions?: ReadonlySet<string>;
}

export interface VerifiedStoryStorageRefResult {
  ok: boolean;
  bucket?: string;
  objectPath?: string;
  isUrl?: boolean;
  ownershipMode?: "owner_prefix" | "story_prefix" | "db_associated_legacy";
  reason?:
    | "empty_ref"
    | "invalid_url"
    | "ssrf_or_untrusted_url_blocked"
    | "path_traversal_blocked"
    | "untrusted_storage_bucket"
    | "untrusted_storage_path"
    | "cross_user_storage_object_blocked"
    | "unowned_or_unassociated_media";
}

function isMatchingExpectedOrigin(
  parsedUrl: URL,
  expectedOrigin?: string,
): boolean {
  if (!expectedOrigin) return false;
  try {
    const exp = new URL(expectedOrigin);
    return (
      exp.protocol === "https:" &&
      !exp.username &&
      !exp.password &&
      (exp.port === "" || exp.port === "443") &&
      parsedUrl.origin.toLowerCase() === exp.origin.toLowerCase()
    );
  } catch {
    return false;
  }
}

/**
 * Resolves and authorizes a storage object reference for a story / owner.
 *
 * Security invariants:
 *   1. Strictly rejects non-HTTPS URLs, untrusted origins, embedded credentials,
 *      non-443 ports, `/rest/v1/`/`/auth/v1/`/`/functions/v1/` pivots, and any
 *      path traversal or control-character sequences.
 *   2. Enforces `allowedBuckets`.
 *   3. Rejects cross-user IDs in any scoping path segment (`cross_user_storage_object_blocked`)
 *      even when present inside a DB column.
 *   4. Permits non-user-prefixed historical paths ONLY when ownership is established
 *      via `storyId` scoping or verified DB association (`associatedWithVerifiedStoryRecord`
 *      or exact presence in `trustedStoryRefs`). Never trusts arbitrary client paths.
 */
export function resolveVerifiedStoryStorageRef(
  rawRef: unknown,
  opts: VerifyStoryStorageRefOptions,
): VerifiedStoryStorageRefResult {
  if (typeof rawRef !== "string" || rawRef.trim().length === 0) {
    return { ok: false, reason: "empty_ref" };
  }
  const trimmed = rawRef.trim();
  if (
    trimmed.length > MAX_STORAGE_REF_LENGTH ||
    CONTROL_CHAR_RE.test(trimmed)
  ) {
    return { ok: false, reason: "ssrf_or_untrusted_url_blocked" };
  }
  if (!SAFE_OWNER_RE.test(opts.storyOwnerId)) {
    return { ok: false, reason: "cross_user_storage_object_blocked" };
  }

  let bucket = "";
  let objectPath = "";
  let isUrl = false;

  if (URL_SCHEME_PREFIX_RE.test(trimmed) || trimmed.startsWith("//")) {
    isUrl = true;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { ok: false, reason: "ssrf_or_untrusted_url_blocked" };
    }
    if (
      parsed.protocol !== "https:" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      (parsed.port !== "" && parsed.port !== "443")
    ) {
      return { ok: false, reason: "ssrf_or_untrusted_url_blocked" };
    }
    if (!isMatchingExpectedOrigin(parsed, opts.expectedOrigin)) {
      return { ok: false, reason: "ssrf_or_untrusted_url_blocked" };
    }
    if (hasRawTraversal(trimmed) || hasRawTraversal(parsed.pathname)) {
      return { ok: false, reason: "path_traversal_blocked" };
    }
    const match =
      /^\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/.exec(
        parsed.pathname,
      );
    if (!match) {
      return { ok: false, reason: "untrusted_storage_path" };
    }
    bucket = match[1];
    try {
      objectPath = decodeURIComponent(match[2]);
    } catch {
      return { ok: false, reason: "path_traversal_blocked" };
    }
  } else {
    if (
      trimmed.startsWith("/") ||
      trimmed.includes("?") ||
      trimmed.includes("#") ||
      hasRawTraversal(trimmed)
    ) {
      return { ok: false, reason: "path_traversal_blocked" };
    }

    const parts = trimmed.split("/");
    const firstSeg = parts[0] ?? "";
    const isKnownBucketPrefix =
      Boolean(opts.allowBucketPrefixedPath) &&
      parts.length >= 2 &&
      (opts.allowedBuckets.has(firstSeg) ||
        PRIVATE_STORAGE_BUCKETS.has(firstSeg) ||
        PUBLIC_STORAGE_BUCKETS.has(firstSeg) ||
        firstSeg === "pdf_exports");

    if (isKnownBucketPrefix) {
      bucket = firstSeg;
      objectPath = parts.slice(1).join("/");
    } else {
      bucket = opts.defaultBucket;
      objectPath = trimmed;
    }
  }

  if (!SAFE_BUCKET_RE.test(bucket) || !opts.allowedBuckets.has(bucket)) {
    return { ok: false, reason: "untrusted_storage_bucket" };
  }

  if (
    hasRawTraversal(objectPath) ||
    objectPath.includes("?") ||
    objectPath.includes("#") ||
    !isSafeStorageObjectPath(objectPath, undefined, {
      allowSingleSegment: Boolean(opts.associatedWithVerifiedStoryRecord),
    })
  ) {
    if (
      objectPath.startsWith("/") ||
      objectPath.endsWith("/") ||
      objectPath.includes("..") ||
      objectPath.includes("\\") ||
      ENCODED_TRAVERSAL_RE.test(objectPath)
    ) {
      return { ok: false, reason: "path_traversal_blocked" };
    }
    return { ok: false, reason: "untrusted_storage_path" };
  }

  const segments = objectPath.split("/");
  const fileName = segments[segments.length - 1] ?? "";
  if (opts.allowedExtensions && opts.allowedExtensions.size > 0) {
    const dot = fileName.lastIndexOf(".");
    const ext = dot >= 0 ? fileName.slice(dot).toLowerCase() : "";
    if (!opts.allowedExtensions.has(ext)) {
      return { ok: false, reason: "untrusted_storage_path" };
    }
  }

  const isDbAssociated =
    opts.associatedWithVerifiedStoryRecord === true ||
    Boolean(opts.trustedStoryRefs?.has(trimmed));

  // Reject any segment that carries a conflicting user identifier (even in DB rows).
  const ownerLower = opts.storyOwnerId.toLowerCase();
  const storyIdLower = opts.storyId?.trim().toLowerCase();

  const seg0 = segments[0] ?? "";
  const seg0Lower = seg0.toLowerCase();
  const seg1Lower = segments.length > 1 ? segments[1].toLowerCase() : "";

  if (looksLikeUserIdentifier(seg0)) {
    const matchesOwner = seg0Lower === ownerLower;
    const matchesStoryScope =
      Boolean(storyIdLower) &&
      seg0Lower === storyIdLower &&
      (bucket === opts.allowStoryIdScopedBucket || isDbAssociated);

    if (!matchesOwner && !matchesStoryScope) {
      return { ok: false, reason: "cross_user_storage_object_blocked" };
    }

    if (matchesStoryScope && !matchesOwner) {
      return {
        ok: true,
        bucket,
        objectPath,
        isUrl,
        ownershipMode: "story_prefix",
      };
    }

    return {
      ok: true,
      bucket,
      objectPath,
      isUrl,
      ownershipMode: "owner_prefix",
    };
  }

  // Non-UUID `storyId` (e.g. "story-123/page.png") in story-scoped bucket or DB row:
  if (storyIdLower && seg0Lower === storyIdLower && (bucket === opts.allowStoryIdScopedBucket || isDbAssociated)) {
    return {
      ok: true,
      bucket,
      objectPath,
      isUrl,
      ownershipMode: "story_prefix",
    };
  }

  // Check nested segment 1 in case of legacy prefix like `stories/<otherUserOrStoryId>/...`
  if (segments.length >= 2 && looksLikeUserIdentifier(segments[1])) {
    const matchesOwnerNested = seg1Lower === ownerLower;
    const matchesStoryNested = Boolean(storyIdLower && seg1Lower === storyIdLower);
    if (!matchesOwnerNested && !matchesStoryNested) {
      return { ok: false, reason: "cross_user_storage_object_blocked" };
    }
  }

  // Legacy path without leading user/story prefix: ONLY permit if directly
  // backed by an ownership-verified DB record for `(storyId, storyOwnerId)`.
  if (isDbAssociated) {
    return {
      ok: true,
      bucket,
      objectPath,
      isUrl,
      ownershipMode: "db_associated_legacy",
    };
  }

  return { ok: false, reason: "unowned_or_unassociated_media" };
}

export interface StorageDeliveryBucketClient {
  getBucket?: (
    bucketId: string,
  ) => Promise<{ data?: { public?: boolean } | null; error?: unknown }>;
  from(bucket: string): {
    download?: (
      path: string,
    ) => Promise<{
      data: Blob | null;
      error: { message?: string } | null;
    }>;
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
}

export interface ResolvedStorageDelivery {
  ok: boolean;
  url?: string;
  signed?: boolean;
  bucketPublic?: boolean;
  reason?: string;
}

/**
 * Resolves a delivery URL for an object in `bucket`:
 *   - Checks `getBucket(bucket)` when available (defaults to private / fail-closed
 *     if `preferSigned` is true or `getBucket` reports `public === false`).
 *   - Uses `createSignedUrl(objectPath, ttlSec)` when the bucket is private or
 *     `preferSigned` is requested; NEVER mints a `/public/` URL for a private bucket.
 *   - Preserves `getPublicUrl` compatibility while a bucket is explicitly `public === true`
 *     and `preferSigned` is false.
 */
export async function resolveStorageDeliveryUrl(
  storage: StorageDeliveryBucketClient,
  bucket: string,
  objectPath: string,
  opts: {
    ttlSec?: number;
    preferSigned?: boolean;
    expectedOwnerId?: string;
    download?: string | boolean;
    allowVerifiedLegacyPath?: boolean;
  } = {},
): Promise<ResolvedStorageDelivery> {
  if (!SAFE_BUCKET_RE.test(bucket)) {
    return { ok: false, reason: "invalid_bucket" };
  }
  if (
    !isSafeStorageObjectPath(
      objectPath,
      opts.allowVerifiedLegacyPath ? undefined : opts.expectedOwnerId,
      { allowSingleSegment: Boolean(opts.allowVerifiedLegacyPath) },
    )
  ) {
    return { ok: false, reason: "unsafe_or_unowned_path" };
  }

  let isPublic = !PRIVATE_STORAGE_BUCKETS.has(bucket);
  if (typeof storage.getBucket === "function") {
    try {
      const bRes = await storage.getBucket(bucket);
      if (bRes?.error || !bRes?.data) {
        isPublic = false;
      } else {
        isPublic = bRes.data.public === true;
      }
    } catch {
      isPublic = false;
    }
  }

  const bucketClient = storage.from(bucket);
  const mustSign = opts.preferSigned === true || !isPublic;

  if (mustSign) {
    if (typeof bucketClient.createSignedUrl !== "function") {
      return { ok: false, bucketPublic: isPublic, reason: "signing_unavailable" };
    }
    const ttl = Math.max(
      60,
      Math.min(opts.ttlSec ?? DEFAULT_SIGNED_URL_TTL_SEC, 86400),
    );
    try {
      const signedRes = await bucketClient.createSignedUrl(
        objectPath,
        ttl,
        opts.download !== undefined ? { download: opts.download } : undefined,
      );
      if (signedRes?.error || !signedRes?.data?.signedUrl) {
        return { ok: false, bucketPublic: isPublic, reason: "sign_failed" };
      }
      return {
        ok: true,
        url: signedRes.data.signedUrl,
        signed: true,
        bucketPublic: isPublic,
      };
    } catch {
      return { ok: false, bucketPublic: isPublic, reason: "sign_failed" };
    }
  }

  const { data } = bucketClient.getPublicUrl(objectPath);
  if (!data?.publicUrl) {
    return { ok: false, bucketPublic: true, reason: "public_url_missing" };
  }
  return {
    ok: true,
    url: data.publicUrl,
    signed: false,
    bucketPublic: true,
  };
}
