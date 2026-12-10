/**
 * batch-download-stories — pure, testable handler for bundling a user's AI
 * stories into a ZIP archive in `story-bundles`.
 *
 * Security invariants (Task 2F-1D-B):
 *   1. Enforces `POST` only (preserving `OPTIONS` CORS preflight); rejects all
 *      other HTTP methods with 405 before touching auth, body, DB, or storage.
 *   2. Authenticates every caller strictly via `extractStrictBearerToken`,
 *      constant-time public anon-key rejection (`isPublicAnonKeyToken`), and
 *      server-side `verifyUserToken(token)` (`auth.getUser(token)`) BEFORE
 *      parsing the request body, checking rate limits, or creating any
 *      service-role client.
 *   3. Enforces a 16 KiB payload size cap on both `Content-Length` and the raw
 *      request body text, and validates `childId`, `storyIds[]`, and `formats[]`
 *      against strict identifier and format allowlists.
 *   4. Enforces per-user rate limiting before creating the service-role client.
 *   5. Enforces paid-feature entitlement (`has_paid_feature(..., 'pdf')`) or
 *      verified `admin`/`owner` role via `queryUserIsAdminOrOwner(admin, userId)`
 *      (pre-Stage A and post-Stage A safe; zero `"owner"` SQL enum casts;
 *      excludes deprecated `"super_admin"`). Fails closed with 500 when the
 *      entitlement RPC errors for a non-admin, and preserves the existing HTTP
 *      200 `{ error: "subscription_required", feature: "pdf", blocked: true }`
 *      contract for unpaid users.
 *   6. Enforces strict story ownership on every selected story:
 *      - When `storyIds` is provided, verifies every returned row in
 *        `ai_story_history` is owned by the authenticated caller
 *        (`row.user_id === userId`) and matches `childId` when supplied;
 *        returns HTTP 403 `{ error: "forbidden" }` immediately if any story
 *        belongs to another user.
 *      - Prevents cross-user access to stories, PDFs, audio, EPUBs, and ZIPs.
 *   7. Completely eliminates arbitrary `fetch(s.pdf_url)` and
 *      `fetch(s.audio_url)` SSRF:
 *      - Zero `fetch()` calls exist in this module or its entrypoint.
 *      - User-editable `pdf_url` and `audio_url` columns on `ai_story_history`
 *        are never fetched over HTTP and never trusted as authorization proof.
 *      - Instead, `resolveVerifiedStorageObject` parses the reference purely
 *        as data, rejecting all non-HTTPS schemes, private/loopback/link-local/
 *        metadata IPs, external hosts (anything outside the project's
 *        `SUPABASE_URL` origin), non-443 ports, embedded credentials, non-storage
 *        endpoints (`/rest/v1/`, `/auth/v1/`, `/functions/v1/`), path traversal
 *        (`..`, `.`, `\`, `%2e`, `%2f`, `%5c`, `%00`), and unauthorized buckets.
 *      - Enforces strict per-format storage bucket allowlists (`"story-pdfs"`
 *        for PDF; `"story-audio"` for MP3; `"story-epubs"` for EPUB) and
 *        verifies that the storage object path is strictly scoped to the
 *        verified `storyOwnerId`. The retired `pdf_exports` bucket is rejected.
 *      - Downloads bytes exclusively via `admin.storage.from(bucket).download(path)`.
 *   8. Enforces per-asset byte limits (15 MB), aggregate ZIP byte limits
 *      (50 MB), per-story text/page limits, and binary content magic-byte
 *      validation (`%PDF-` for PDF, ID3v2 / MPEG frame sync for MP3, and
 *      `PK\x03\x04` for EPUB).
 *   9. Sanitizes `failed_items`, job error fields, and HTTP 500 responses to
 *      closed machine error codes, and sets `Cache-Control: no-store`.
 */

import { isSafeUserId } from "../_shared/backupAuth.ts";
import {
  extractStrictBearerToken,
  isPublicAnonKeyToken,
  isSafeResourceId,
  queryUserIsAdminOrOwner,
  sanitizeBoundedText,
  type UserRolesReadClient,
} from "../_shared/privilegedRoles.ts";
import { parseTrustedSupabaseOrigin } from "../_shared/safeImageFetch.ts";
import {
  MAX_STORAGE_REF_LENGTH as SHARED_MAX_STORAGE_REF_LENGTH,
  resolveVerifiedStoryStorageRef,
} from "../_shared/storageUrlCore.ts";

export const BUNDLES_BUCKET = "story-bundles";
export const EPUB_BUCKET = "story-epubs";
// `pdf_exports` is retired: PDFs live only in `story-pdfs` under `<userId>/`.
// A `pdf_exports/...` reference is recognised as a bucket and then rejected.
export const ALLOWED_PDF_BUCKETS: ReadonlySet<string> = new Set([
  "story-pdfs",
]);
export const ALLOWED_AUDIO_BUCKETS: ReadonlySet<string> = new Set([
  "story-audio",
]);
export const ALLOWED_BATCH_FORMATS: ReadonlySet<string> = new Set([
  "pdf",
  "mp3",
  "txt",
  "epub",
]);

export { SIGNED_BUNDLE_URL_TTL_SECONDS } from "../_shared/bundleTtl.ts";
import { SIGNED_BUNDLE_URL_TTL_SECONDS } from "../_shared/bundleTtl.ts";
export const MAX_BATCH_PAYLOAD_BYTES = 16_384; // 16 KiB
export const MAX_BATCH_STORIES = 100;
export const MAX_BATCH_STORY_PAGES = 30;
export const MAX_BATCH_PAGE_TEXT_CHARS = 10_000;
export const MAX_BATCH_ASSET_BYTES = 15_000_000; // 15 MB per PDF/MP3/EPUB file
export const MAX_BATCH_TOTAL_BYTES = 50_000_000; // 50 MB total across ZIP bundle
export const MAX_STORAGE_REF_LENGTH = SHARED_MAX_STORAGE_REF_LENGTH;

export type BatchFormat = "pdf" | "mp3" | "txt" | "epub";

export type BatchFailureReason =
  | "empty_story"
  | "no_pdf_generated"
  | "no_audio_generated"
  | "epub_not_found"
  | "ssrf_or_untrusted_url_blocked"
  | "untrusted_storage_bucket"
  | "untrusted_storage_path"
  | "path_traversal_blocked"
  | "cross_user_storage_object_blocked"
  | "storage_object_not_found"
  | "file_too_large"
  | "bundle_size_limit_exceeded"
  | "empty_file"
  | "invalid_pdf_content"
  | "invalid_audio_content"
  | "invalid_epub_content"
  | "download_failed";

export type ResolveStorageRefResult =
  | {
    ok: true;
    bucket: string;
    objectPath: string;
  }
  | {
    ok: false;
    reason: BatchFailureReason;
  };

export interface BatchStoryRow {
  id: string;
  user_id?: unknown;
  title: string | null;
  pages: unknown;
  generated_story: unknown;
  language: string | null;
  pdf_url: string | null;
  audio_url: string | null;
  child_id: string | null;
}

export interface BatchFailedItem {
  storyId: string;
  title: string;
  format: BatchFormat;
  reason: BatchFailureReason;
}

export interface BatchZipEntry {
  path: string;
  data: string | Uint8Array;
}

export interface BatchRateLimitResult {
  allowed: boolean;
  retryAfter?: number;
  reason?: string;
  status?: number;
  error?: string;
}

export interface BatchDownloadAdminClient extends UserRolesReadClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { message?: string } | null }>;
  from(table: string): any;
  storage: {
    from(bucket: string): {
      download(
        path: string,
      ): Promise<{
        data: Blob | null;
        error: { message?: string } | null;
      }>;
      upload(
        path: string,
        bytes: Uint8Array,
        opts: { contentType: string; upsert: boolean },
      ): Promise<{ error: { message?: string } | null }>;
      createSignedUrl(
        path: string,
        expiresIn: number,
      ): Promise<{
        data: { signedUrl?: string } | null;
        error: { message?: string } | null;
      }>;
    };
  };
}

export interface BatchDownloadDeps {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  corsHeaders: Record<string, string>;
  verifyUserToken: (token: string) => Promise<{ id: string } | null>;
  checkRateLimit: (userId: string) => Promise<BatchRateLimitResult>;
  /** Invoked ONLY after authentication, input validation, and rate limiting pass. */
  createAdminClient: () => BatchDownloadAdminClient;
  /** Packs validated ZIP entries into a binary `.zip` archive. */
  packZip: (entries: BatchZipEntry[]) => Promise<Uint8Array>;
  /**
   * Optional background task scheduler (e.g. `EdgeRuntime.waitUntil` in Deno).
   * When omitted (e.g. in deterministic unit tests), batch processing completes
   * before `handleBatchDownloadStories` resolves.
   */
  scheduleBackground?: (task: Promise<void>) => void;
  maxAssetBytes?: number;
  maxTotalBytes?: number;
}

export function safeName(s: string): string {
  return (
    (s || "story")
      .replace(/[^a-zA-Z0-9-_\u0600-\u06FF]+/g, "_")
      .slice(0, 60) || "story"
  );
}

export function safeAsciiFilename(s: string): string {
  return (
    (s || "story").replace(/[^a-zA-Z0-9-_]+/g, "_").slice(0, 60) || "story"
  );
}

export function buildTxt(title: string, pages: { text: string }[]): string {
  const cleanTitle = (title || "Story").trim().slice(0, 200) || "Story";
  return `${cleanTitle}\n${"=".repeat(cleanTitle.length)}\n\n${pages
    .map((p, i) => `Page ${i + 1}\n\n${p.text}`)
    .join("\n\n---\n\n")}\n`;
}

/**
 * Validates that downloaded bytes begin with a genuine `%PDF-` header.
 */
export function isValidPdfBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 && // '%'
    bytes[1] === 0x50 && // 'P'
    bytes[2] === 0x44 && // 'D'
    bytes[3] === 0x46 && // 'F'
    bytes[4] === 0x2d // '-'
  );
}

/**
 * Validates that downloaded bytes begin with an ID3v2 header (`"ID3"`) or a
 * valid MPEG audio frame sync word (`0xFF` + `0xE0..0xFF` with valid version
 * and layer bits), optionally preceded by leading zero padding bytes.
 */
export function isValidMp3Bytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;

  // 1. ID3v2 tag header ("ID3")
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return true;
  }

  // Allow up to 64 leading zero padding bytes before the first MPEG frame sync.
  let offset = 0;
  const maxZeroScan = Math.min(bytes.byteLength - 2, 64);
  while (offset < maxZeroScan && bytes[offset] === 0x00) {
    offset++;
  }

  if (offset + 1 >= bytes.byteLength) return false;
  const b0 = bytes[offset];
  const b1 = bytes[offset + 1];

  // MPEG frame sync: 11 set bits (b0 === 0xFF and top 3 bits of b1 === 111),
  // MPEG version bits ((b1 & 0x18) !== 0x08 reserved), and layer bits
  // ((b1 & 0x06) !== 0x00 reserved).
  if (
    b0 === 0xff &&
    (b1 & 0xe0) === 0xe0 &&
    (b1 & 0x18) !== 0x08 &&
    (b1 & 0x06) !== 0x00
  ) {
    return true;
  }

  return false;
}

/**
 * Validates that downloaded EPUB bytes begin with a ZIP Local File Header
 * (`PK\x03\x04`).
 */
export function isValidEpubBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 && // 'P'
    bytes[1] === 0x4b && // 'K'
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

/**
 * Parses a database `pdf_url` or `audio_url` string purely as data (NEVER
 * making any network request) and resolves it to a verified `(bucket, objectPath)`
 * in Supabase Storage owned by `storyOwnerId`.
 *
 * Fails closed against:
 *   - Non-HTTPS schemes (`http:`, `file:`, `data:`, `ftp:`, `gopher:`, etc.)
 *   - Private, loopback, link-local, cloud metadata, or IP literal hosts
 *   - Any external host outside the project's `SUPABASE_URL` origin
 *   - Non-standard ports or embedded URL credentials
 *   - Non-storage Supabase paths (`/rest/v1/`, `/auth/v1/`, `/functions/v1/`)
 *   - Path traversal (`..`, `.`, `\`, `%2e`, `%2f`, `%5c`, `%00`)
 *   - Disallowed buckets (e.g. `user-backups`, `story-bundles`, `story-images`)
 *   - Cross-user or cross-story object paths
 */
export function resolveVerifiedStorageObject(
  rawUrlOrPath: unknown,
  format: "pdf" | "mp3",
  opts: {
    supabaseUrl?: string;
    storyOwnerId: string;
    storyId: string;
    associatedWithVerifiedStoryRecord?: boolean;
  },
): ResolveStorageRefResult {
  if (typeof rawUrlOrPath !== "string" || rawUrlOrPath.trim().length === 0) {
    return {
      ok: false,
      reason: format === "pdf" ? "no_pdf_generated" : "no_audio_generated",
    };
  }
  if (
    !isSafeUserId(opts.storyOwnerId) ||
    !isSafeResourceId(opts.storyId, 64)
  ) {
    return { ok: false, reason: "cross_user_storage_object_blocked" };
  }

  const trustedOrigin = parseTrustedSupabaseOrigin(opts.supabaseUrl);
  const resolved = resolveVerifiedStoryStorageRef(rawUrlOrPath, {
    allowedBuckets:
      format === "pdf" ? ALLOWED_PDF_BUCKETS : ALLOWED_AUDIO_BUCKETS,
    defaultBucket: format === "pdf" ? "story-pdfs" : "story-audio",
    expectedOrigin: trustedOrigin ?? undefined,
    storyOwnerId: opts.storyOwnerId,
    storyId: opts.storyId,
    allowBucketPrefixedPath: true,
    associatedWithVerifiedStoryRecord: opts.associatedWithVerifiedStoryRecord,
    allowedExtensions: new Set([format === "pdf" ? ".pdf" : ".mp3"]),
  });

  if (!resolved.ok || !resolved.bucket || !resolved.objectPath) {
    switch (resolved.reason) {
      case "empty_ref":
        return {
          ok: false,
          reason: format === "pdf" ? "no_pdf_generated" : "no_audio_generated",
        };
      case "path_traversal_blocked":
        return { ok: false, reason: "path_traversal_blocked" };
      case "untrusted_storage_bucket":
        return { ok: false, reason: "untrusted_storage_bucket" };
      case "untrusted_storage_path":
        return { ok: false, reason: "untrusted_storage_path" };
      case "cross_user_storage_object_blocked":
      case "unowned_or_unassociated_media":
        return { ok: false, reason: "cross_user_storage_object_blocked" };
      case "invalid_url":
      case "ssrf_or_untrusted_url_blocked":
      default:
        return { ok: false, reason: "ssrf_or_untrusted_url_blocked" };
    }
  }

  return {
    ok: true,
    bucket: resolved.bucket,
    objectPath: resolved.objectPath,
  };
}

function extractStoryTextPages(story: BatchStoryRow): { text: string }[] {
  if (Array.isArray(story.pages) && story.pages.length > 0) {
    return (story.pages as unknown[])
      .slice(0, MAX_BATCH_STORY_PAGES)
      .map((raw) => {
        const p = (raw ?? {}) as { text?: unknown; content?: unknown };
        const text = String(p.text ?? p.content ?? "")
          .trim()
          .slice(0, MAX_BATCH_PAGE_TEXT_CHARS);
        return { text };
      })
      .filter((p) => p.text.length > 0);
  }
  const generated = (story.generated_story ?? null) as { text?: unknown } | null;
  const txt = String(generated?.text ?? "");
  return txt
    .split(/\n{2,}/)
    .map((t) => ({
      text: t.trim().slice(0, MAX_BATCH_PAGE_TEXT_CHARS),
    }))
    .filter((p) => p.text.length > 0)
    .slice(0, MAX_BATCH_STORY_PAGES);
}

async function isJobCancelled(
  admin: BatchDownloadAdminClient,
  jobId: string,
): Promise<boolean> {
  try {
    const { data } = await admin
      .from("batch_export_jobs")
      .select("cancel_requested")
      .eq("id", jobId)
      .maybeSingle();
    return Boolean((data as { cancel_requested?: unknown } | null)?.cancel_requested);
  } catch {
    return false;
  }
}

async function downloadAndValidateStorageBytes(args: {
  admin: BatchDownloadAdminClient;
  bucket: string;
  objectPath: string;
  format: "pdf" | "mp3" | "epub";
  maxAssetBytes: number;
  remainingTotalBytes: number;
}): Promise<
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: BatchFailureReason }
> {
  const {
    admin,
    bucket,
    objectPath,
    format,
    maxAssetBytes,
    remainingTotalBytes,
  } = args;

  if (remainingTotalBytes <= 0) {
    return { ok: false, reason: "bundle_size_limit_exceeded" };
  }

  let dl: Blob | null = null;
  try {
    const res = await admin.storage.from(bucket).download(objectPath);
    if (res.error || !res.data) {
      return {
        ok: false,
        reason:
          format === "epub" ? "epub_not_found" : "storage_object_not_found",
      };
    }
    dl = res.data;
  } catch {
    return { ok: false, reason: "download_failed" };
  }

  // Enforce per-asset size cap BEFORE reading into memory, then check
  // aggregate bundle budget.
  if (typeof dl.size === "number") {
    if (dl.size <= 0) {
      return { ok: false, reason: "empty_file" };
    }
    if (dl.size > maxAssetBytes) {
      return { ok: false, reason: "file_too_large" };
    }
    if (dl.size > remainingTotalBytes) {
      return { ok: false, reason: "bundle_size_limit_exceeded" };
    }
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await dl.arrayBuffer());
  } catch {
    return { ok: false, reason: "download_failed" };
  }

  if (bytes.byteLength === 0) {
    return { ok: false, reason: "empty_file" };
  }
  if (bytes.byteLength > maxAssetBytes) {
    return { ok: false, reason: "file_too_large" };
  }
  if (bytes.byteLength > remainingTotalBytes) {
    return { ok: false, reason: "bundle_size_limit_exceeded" };
  }

  if (format === "pdf" && !isValidPdfBytes(bytes)) {
    return { ok: false, reason: "invalid_pdf_content" };
  }
  if (format === "mp3" && !isValidMp3Bytes(bytes)) {
    return { ok: false, reason: "invalid_audio_content" };
  }
  if (format === "epub" && !isValidEpubBytes(bytes)) {
    return { ok: false, reason: "invalid_epub_content" };
  }

  return { ok: true, bytes };
}

export async function processBatchDownloadJob(args: {
  admin: BatchDownloadAdminClient;
  jobId: string;
  userId: string;
  stories: BatchStoryRow[];
  formats: BatchFormat[];
  supabaseUrl?: string;
  packZip: (entries: BatchZipEntry[]) => Promise<Uint8Array>;
  maxAssetBytes: number;
  maxTotalBytes: number;
}): Promise<void> {
  const {
    admin,
    jobId,
    userId,
    stories,
    formats,
    supabaseUrl,
    packZip,
    maxAssetBytes,
    maxTotalBytes,
  } = args;

  const entries: BatchZipEntry[] = [];
  const usedFolders = new Set<string>();
  let completed = 0;
  let totalBundledBytes = 0;
  const failed: BatchFailedItem[] = [];

  const pushFail = (
    s: BatchStoryRow,
    format: BatchFormat,
    reason: BatchFailureReason,
  ) => {
    const rawTitle =
      typeof s.title === "string" && s.title.trim().length > 0
        ? s.title.trim()
        : `story-${String(s.id).slice(0, 6)}`;
    failed.push({
      storyId: s.id,
      title: sanitizeBoundedText(rawTitle, 120) || `story-${String(s.id).slice(0, 6)}`,
      format,
      reason,
    });
  };

  try {
    for (const s of stories) {
      if (await isJobCancelled(admin, jobId)) {
        await admin
          .from("batch_export_jobs")
          .update({
            status: "cancelled",
            completed,
            failed_items: failed,
          })
          .eq("id", jobId)
          .eq("user_id", userId);
        return;
      }

      // Defense-in-depth: re-verify story ownership before processing any asset.
      const storyOwnerId =
        typeof s.user_id === "string" && s.user_id.trim().length > 0
          ? s.user_id.trim()
          : userId;
      if (
        !isSafeUserId(storyOwnerId) ||
        storyOwnerId !== userId ||
        !isSafeResourceId(s.id, 64)
      ) {
        for (const fmt of formats) {
          pushFail(s, fmt, "cross_user_storage_object_blocked");
        }
        completed++;
        await admin
          .from("batch_export_jobs")
          .update({
            completed,
            failed_items: failed,
          })
          .eq("id", jobId)
          .eq("user_id", userId);
        continue;
      }

      const baseFolder = safeName(s.title || `story-${s.id.slice(0, 6)}`);
      const folderName = usedFolders.has(baseFolder)
        ? `${baseFolder}-${s.id.slice(0, 6)}`
        : baseFolder;
      usedFolders.add(folderName);

      const fileBase = safeName(s.title || "story");
      const pages = extractStoryTextPages(s);

      if (formats.includes("txt")) {
        if (pages.length > 0) {
          const txtContent = buildTxt(s.title || "Story", pages);
          const txtByteLen = new TextEncoder().encode(txtContent).byteLength;
          if (totalBundledBytes + txtByteLen <= maxTotalBytes) {
            entries.push({
              path: `${folderName}/${fileBase}.txt`,
              data: txtContent,
            });
            totalBundledBytes += txtByteLen;
          } else {
            pushFail(s, "txt", "bundle_size_limit_exceeded");
          }
        } else {
          pushFail(s, "txt", "empty_story");
        }
      }

      if (formats.includes("pdf")) {
        if (!s.pdf_url) {
          pushFail(s, "pdf", "no_pdf_generated");
        } else {
          const resolved = resolveVerifiedStorageObject(s.pdf_url, "pdf", {
            supabaseUrl,
            storyOwnerId,
            storyId: s.id,
            associatedWithVerifiedStoryRecord: true,
          });
          if (resolved.ok === false) {
            pushFail(s, "pdf", resolved.reason);
          } else if (resolved.ok === true) {
            const dlRes = await downloadAndValidateStorageBytes({
              admin,
              bucket: resolved.bucket,
              objectPath: resolved.objectPath,
              format: "pdf",
              maxAssetBytes,
              remainingTotalBytes: maxTotalBytes - totalBundledBytes,
            });
            if (dlRes.ok === true) {
              entries.push({
                path: `${folderName}/${fileBase}.pdf`,
                data: dlRes.bytes,
              });
              totalBundledBytes += dlRes.bytes.byteLength;
            } else if (dlRes.ok === false) {
              pushFail(s, "pdf", dlRes.reason);
            }
          }
        }
      }

      if (formats.includes("mp3")) {
        if (!s.audio_url) {
          pushFail(s, "mp3", "no_audio_generated");
        } else {
          const resolved = resolveVerifiedStorageObject(s.audio_url, "mp3", {
            supabaseUrl,
            storyOwnerId,
            storyId: s.id,
            associatedWithVerifiedStoryRecord: true,
          });
          if (resolved.ok === false) {
            pushFail(s, "mp3", resolved.reason);
          } else if (resolved.ok === true) {
            const dlRes = await downloadAndValidateStorageBytes({
              admin,
              bucket: resolved.bucket,
              objectPath: resolved.objectPath,
              format: "mp3",
              maxAssetBytes,
              remainingTotalBytes: maxTotalBytes - totalBundledBytes,
            });
            if (dlRes.ok === true) {
              entries.push({
                path: `${folderName}/${fileBase}.mp3`,
                data: dlRes.bytes,
              });
              totalBundledBytes += dlRes.bytes.byteLength;
            } else if (dlRes.ok === false) {
              pushFail(s, "mp3", dlRes.reason);
            }
          }
        }
      }

      if (formats.includes("epub")) {
        // Check canonical ASCII-sanitized path written by `export-story-epub`
        // first, then fallback to Unicode-sanitized `safeName` if different.
        const asciiPath = `${storyOwnerId}/${safeAsciiFilename(s.title || "story")}-${s.id.slice(0, 8)}.epub`;
        const unicodePath = `${storyOwnerId}/${safeName(s.title || "story")}-${s.id.slice(0, 8)}.epub`;

        let dlRes = await downloadAndValidateStorageBytes({
          admin,
          bucket: EPUB_BUCKET,
          objectPath: asciiPath,
          format: "epub",
          maxAssetBytes,
          remainingTotalBytes: maxTotalBytes - totalBundledBytes,
        });
        if (
          dlRes.ok === false &&
          dlRes.reason === "epub_not_found" &&
          unicodePath !== asciiPath
        ) {
          dlRes = await downloadAndValidateStorageBytes({
            admin,
            bucket: EPUB_BUCKET,
            objectPath: unicodePath,
            format: "epub",
            maxAssetBytes,
            remainingTotalBytes: maxTotalBytes - totalBundledBytes,
          });
        }

        if (dlRes.ok === true) {
          entries.push({
            path: `${folderName}/${fileBase}.epub`,
            data: dlRes.bytes,
          });
          totalBundledBytes += dlRes.bytes.byteLength;
        } else if (dlRes.ok === false) {
          pushFail(s, "epub", dlRes.reason);
        }
      }

      completed++;
      await admin
        .from("batch_export_jobs")
        .update({
          completed,
          failed_items: failed,
        })
        .eq("id", jobId)
        .eq("user_id", userId);
    }

    const bundle = await packZip(entries);
    const bundlePath = `${userId}/${jobId}.zip`;
    const { error: upErr } = await admin.storage
      .from(BUNDLES_BUCKET)
      .upload(bundlePath, bundle, {
        contentType: "application/zip",
        upsert: true,
      });
    if (upErr) {
      throw new Error("bundle_upload_failed");
    }

    const { data: signed } = await admin.storage
      .from(BUNDLES_BUCKET)
      .createSignedUrl(bundlePath, SIGNED_BUNDLE_URL_TTL_SECONDS);

    await admin
      .from("batch_export_jobs")
      .update({
        status: "completed",
        completed,
        failed_items: failed,
        bundle_path: bundlePath,
        bundle_url: signed?.signedUrl ?? null,
      })
      .eq("id", jobId)
      .eq("user_id", userId);
  } catch {
    await admin
      .from("batch_export_jobs")
      .update({
        status: "failed",
        failed_items: failed,
        error: "batch_processing_failed",
      })
      .eq("id", jobId)
      .eq("user_id", userId);
  }
}

export async function handleBatchDownloadStories(
  req: Request,
  deps: BatchDownloadDeps,
): Promise<Response> {
  const { corsHeaders } = deps;

  const json = (
    obj: unknown,
    status = 200,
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
    return json(
      { error: "method_not_allowed" },
      405,
      { Allow: "POST, OPTIONS" },
    );
  }

  try {
    // 1. Authenticate caller strictly BEFORE reading request body or creating
    //    any privileged database/storage client.
    const token = extractStrictBearerToken(req.headers.get("Authorization"));
    if (!token || isPublicAnonKeyToken(token, deps.supabaseAnonKey)) {
      return json({ error: "unauthorized" }, 401);
    }

    let verifiedUser: { id: string } | null = null;
    try {
      verifiedUser = await deps.verifyUserToken(token);
    } catch {
      verifiedUser = null;
    }

    const userId =
      verifiedUser && typeof verifiedUser.id === "string"
        ? verifiedUser.id.trim()
        : "";
    if (!userId || !isSafeUserId(userId)) {
      return json({ error: "unauthorized" }, 401);
    }

    // 2. Enforce payload size cap (both Content-Length and raw text length)
    //    and validate `childId`, `storyIds`, and `formats`.
    const cl = Number(req.headers.get("content-length") || "0");
    if (Number.isFinite(cl) && cl > MAX_BATCH_PAYLOAD_BYTES) {
      return json({ error: "payload_too_large" }, 413);
    }

    let rawText = "";
    try {
      rawText = await req.text();
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    if (rawText.length > MAX_BATCH_PAYLOAD_BYTES) {
      return json({ error: "payload_too_large" }, 413);
    }

    let parsedBody: Record<string, unknown> = {};
    if (rawText.trim().length > 0) {
      try {
        const parsed = JSON.parse(rawText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return json({ error: "invalid_json" }, 400);
        }
        parsedBody = parsed as Record<string, unknown>;
      } catch {
        return json({ error: "invalid_json" }, 400);
      }
    }

    // Validate optional `childId`
    let childId: string | null = null;
    if (
      parsedBody.childId !== undefined &&
      parsedBody.childId !== null &&
      parsedBody.childId !== ""
    ) {
      if (typeof parsedBody.childId !== "string") {
        return json({ error: "invalid_childId" }, 400);
      }
      const trimmedChildId = parsedBody.childId.trim();
      if (!isSafeResourceId(trimmedChildId, 64)) {
        return json({ error: "invalid_childId" }, 400);
      }
      childId = trimmedChildId;
    }

    // Validate optional `storyIds`
    let storyIds: string[] | null = null;
    if (parsedBody.storyIds !== undefined && parsedBody.storyIds !== null) {
      if (
        !Array.isArray(parsedBody.storyIds) ||
        parsedBody.storyIds.length === 0 ||
        parsedBody.storyIds.length > MAX_BATCH_STORIES
      ) {
        return json({ error: "invalid_storyIds" }, 400);
      }
      const seenStoryIds = new Set<string>();
      for (const rawId of parsedBody.storyIds) {
        if (typeof rawId !== "string") {
          return json({ error: "invalid_storyIds" }, 400);
        }
        const trimmedId = rawId.trim();
        if (!isSafeResourceId(trimmedId, 64)) {
          return json({ error: "invalid_storyIds" }, 400);
        }
        seenStoryIds.add(trimmedId);
      }
      storyIds = Array.from(seenStoryIds);
    }

    // Validate `formats`
    if (
      !Array.isArray(parsedBody.formats) ||
      parsedBody.formats.length === 0
    ) {
      return json({ error: "no_formats" }, 400);
    }
    const seenFormats = new Set<BatchFormat>();
    for (const rawFmt of parsedBody.formats) {
      if (typeof rawFmt !== "string") {
        return json({ error: "invalid_formats" }, 400);
      }
      const fmt = rawFmt.trim().toLowerCase();
      if (!ALLOWED_BATCH_FORMATS.has(fmt)) {
        return json({ error: "invalid_formats" }, 400);
      }
      seenFormats.add(fmt as BatchFormat);
    }
    const formats = Array.from(seenFormats);
    if (formats.length === 0) {
      return json({ error: "no_formats" }, 400);
    }

    // 3. Per-user rate limit BEFORE instantiating the service-role client.
    const rl = await deps.checkRateLimit(userId);
    if (!rl.allowed) {
      const retryAfter = rl.retryAfter ?? 60;
      const isUnavailable =
        rl.status === 503 || rl.reason === "rate_limiter_unavailable";
      return json(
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

    // 4. Only now instantiate the service-role client.
    const admin = deps.createAdminClient();

    // 5. Paid-feature entitlement & pre/post-Stage A admin/owner verification.
    const [{ data: paidRaw, error: paidErr }, isAdminOrOwner] =
      await Promise.all([
        admin.rpc("has_paid_feature", { _user_id: userId, _feature: "pdf" }),
        queryUserIsAdminOrOwner(admin, userId),
      ]);

    const paidAllowed = !paidErr && paidRaw === true;
    if (paidErr && !isAdminOrOwner) {
      return json({ error: "subscription_check_failed" }, 500);
    }
    if (!paidAllowed && !isAdminOrOwner) {
      return json(
        { error: "subscription_required", feature: "pdf", blocked: true },
        200,
      );
    }

    // 6. Query requested stories and strictly enforce story ownership on every
    //    selected story.
    let q = admin
      .from("ai_story_history")
      .select(
        "id, user_id, title, pages, generated_story, language, pdf_url, audio_url, child_id",
      );

    if (storyIds && storyIds.length > 0) {
      // Query by `in("id", storyIds)` without pre-filtering by `user_id` so we
      // can detect and explicitly deny cross-user story IDs with 403 Forbidden.
      q = q.in("id", storyIds);
    } else {
      q = q.eq("user_id", userId);
      if (childId) {
        q = q.eq("child_id", childId);
      }
    }

    const { data: storiesRaw, error: sErr } = await q
      .order("created_at", { ascending: false })
      .limit(MAX_BATCH_STORIES);

    if (sErr) {
      return json({ error: "fetch_failed" }, 500);
    }

    const storiesList = Array.isArray(storiesRaw)
      ? (storiesRaw as BatchStoryRow[])
      : [];
    if (storiesList.length === 0) {
      return json({ error: "no_stories" }, 404);
    }

    for (const row of storiesList) {
      const rowOwnerId =
        typeof row.user_id === "string" ? row.user_id.trim() : "";
      if (!isSafeUserId(rowOwnerId) || rowOwnerId !== userId) {
        return json({ error: "forbidden" }, 403);
      }
      if (!isSafeResourceId(row.id, 64)) {
        return json({ error: "fetch_failed" }, 500);
      }
      if (childId && row.child_id !== childId) {
        return json({ error: "forbidden" }, 403);
      }
    }

    // 7. Create batch export job row scoped strictly to `userId`.
    const { data: jobRow, error: jErr } = await admin
      .from("batch_export_jobs")
      .insert({
        user_id: userId,
        child_id: childId,
        formats,
        status: "running",
        total: storiesList.length,
        completed: 0,
        failed_items: [],
        cancel_requested: false,
      })
      .select("id")
      .single();

    const jobId =
      jobRow && typeof (jobRow as { id?: unknown }).id === "string"
        ? ((jobRow as { id: string }).id.trim())
        : "";
    if (jErr || !jobId || !isSafeResourceId(jobId, 64)) {
      return json({ error: "job_create_failed" }, 500);
    }

    const work = processBatchDownloadJob({
      admin,
      jobId,
      userId,
      stories: storiesList,
      formats,
      supabaseUrl: deps.supabaseUrl,
      packZip: deps.packZip,
      maxAssetBytes: deps.maxAssetBytes ?? MAX_BATCH_ASSET_BYTES,
      maxTotalBytes: deps.maxTotalBytes ?? MAX_BATCH_TOTAL_BYTES,
    });

    if (deps.scheduleBackground) {
      deps.scheduleBackground(work);
    } else {
      await work;
    }

    return json({
      jobId,
      total: storiesList.length,
      status: "running",
    });
  } catch {
    return json({ error: "internal_error" }, 500);
  }
}
