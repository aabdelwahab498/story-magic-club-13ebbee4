/**
 * export-story-pdf — pure testable handler.
 *
 * Security invariants (Task 2F-1A — Fix C2):
 *   - Strict Bearer authentication via `verifyUserToken(token)` before creating
 *     or using the service-role client (rejects missing/malformed tokens and
 *     public anon keys).
 *   - UNCONDITIONAL paid-feature entitlement enforcement (`has_paid_feature(..., 'pdf')`)
 *     or verified privileged role (`has_role(..., 'admin')`, which also recognizes
 *     `owner` once Stage A SQL is active) — regardless of whether `pages` is
 *     supplied or empty.
 *   - UNCONDITIONAL ownership/privileged verification whenever `storyId` is
 *     supplied — even when a non-empty `pages` array is sent in the request body.
 *   - Prevents cross-user writes to `ai_story_history` by verifying ownership
 *     upfront AND scoping the `UPDATE` with both `.eq("id", storyId)` and
 *     `.eq("user_id", verifiedStoryOwnerId)`.
 *   - Restricts server-side image fetching strictly to explicitly trusted HTTPS
 *     sources via `validateTrustedImageUrl` + `fetchSafeImageBytes` (blocks
 *     private/loopback/link-local/metadata IPs, unsafe schemes, non-443 ports,
 *     non-storage Supabase API paths, unsafe redirects, oversized payloads, and
 *     slowloris/hung connections).
 */

import { isSafeUserId, timingSafeEqual } from "../_shared/backupAuth.ts";
import {
  DEFAULT_IMAGE_FETCH_TIMEOUT_MS,
  DEFAULT_MAX_IMAGE_BYTES,
  parseTrustedImageHosts,
  prevalidateStoryImageRef,
  resolveSafeStoryImageBytes,
  type ResolveSafeImageOptions,
} from "../_shared/safeImageFetch.ts";
import type { StorageDeliveryBucketClient } from "../_shared/storageUrlCore.ts";

export const PDF_BUCKET = "story-pdfs";
export const SIGNED_URL_TTL_SECONDS = 60 * 60 * 24;
export const MAX_PAGES = 30;
export const MAX_IMAGES = 15;
export const MAX_IMAGE_BYTES = DEFAULT_MAX_IMAGE_BYTES;
export const MAX_TOTAL_IMAGE_BYTES = 6_000_000;
export const IMAGE_FETCH_TIMEOUT_MS = DEFAULT_IMAGE_FETCH_TIMEOUT_MS;

const SAFE_STORY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface PageInput {
  page_number?: number;
  pageNumber?: number;
  index?: number;
  text?: string;
  content?: string;
  narration?: string;
  illustration_url?: string | null;
  image_url?: string | null;
  imageUrl?: string | null;
  emotion_tag?: string | null;
  emotionTag?: string | null;
}

export interface ExportPdfRequest {
  storyId?: unknown;
  story_id?: unknown;
  child_id?: unknown;
  title?: unknown;
  pages?: unknown;
  language?: unknown;
  child_name?: unknown;
  theme_color?: unknown;
  emotion_tags?: unknown;
  force?: unknown;
  skipImages?: unknown;
  maxImages?: unknown;
}

export interface NormalizedPage {
  pageNumber: number;
  text: string;
  imageUrl: string | null;
  emotionTag: string | null;
}

export interface EmbeddedPageImage {
  bytes: Uint8Array;
  format: "png" | "jpeg";
}

export interface StoryPdfRenderArgs {
  title: string;
  childName: string | null;
  pages: Array<NormalizedPage & { image: EmbeddedPageImage | null }>;
}

export interface StoryPdfAdminClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { message: string } | null }>;
  from(table: string): any;
  storage: {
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
      getPublicUrl?: (path: string) => { data: { publicUrl: string } };
      upload(
        path: string,
        bytes: Uint8Array,
        opts: { contentType: string; upsert: boolean },
      ): Promise<{ error: { message: string } | null }>;
      createSignedUrl(
        path: string,
        expiresIn: number,
        opts?: { download?: string },
      ): Promise<{
        data: { signedUrl?: string } | null;
        error: { message: string } | null;
      }>;
    };
  };
}

export interface StoryPdfRateLimitResult {
  allowed: boolean;
  retryAfter?: number;
  reason?: string;
  status?: number;
  error?: string;
}

export interface ExportStoryPdfDeps {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  extraTrustedImageHosts?: string;
  corsHeaders: Record<string, string>;
  verifyUserToken: (token: string) => Promise<{ id: string } | null>;
  checkRateLimit: (userId: string) => Promise<StoryPdfRateLimitResult>;
  /** Invoked ONLY after authentication, payload parsing, and rate limiting succeed. */
  createAdminClient: () => StoryPdfAdminClient;
  renderPdf: (args: StoryPdfRenderArgs) => Promise<Uint8Array>;
  fetchFn?: typeof fetch;
  resolveDns?: (hostname: string) => Promise<string[]>;
  requirePinnedExternalTransport?: boolean;
  imageTimeoutMs?: number;
  maxImageBytes?: number;
  now?: () => Date;
}

function extractBearerToken(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export function slug(input: string, fallback = "story"): string {
  const cleaned = (input || "")
    .replace(/[^\p{L}\p{N}\-_ ]+/gu, "")
    .replace(/\s+/g, "-")
    .slice(0, 60);
  return cleaned || fallback;
}

export function normalizeText(input: unknown): string {
  return String(input ?? "").replace(/\r\n/g, "\n").trim();
}

export function normalizePages(input: unknown): NormalizedPage[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((raw, i) => {
      const p = (raw ?? {}) as PageInput;
      const explicitNumber =
        typeof p.page_number === "number"
          ? p.page_number
          : typeof p.pageNumber === "number"
            ? p.pageNumber
            : typeof p.index === "number"
              ? p.index + 1
              : i + 1;
      const rawImg = p.illustration_url ?? p.image_url ?? p.imageUrl ?? null;
      const imageUrl =
        typeof rawImg === "string" && rawImg.trim().length > 0
          ? rawImg.trim()
          : null;
      const rawEmotion = p.emotion_tag ?? p.emotionTag ?? null;
      const emotionTag =
        typeof rawEmotion === "string" && rawEmotion.trim().length > 0
          ? rawEmotion.trim().slice(0, 40)
          : null;
      return {
        pageNumber: Math.max(1, explicitNumber),
        text: normalizeText(p.text ?? p.content ?? p.narration),
        imageUrl,
        emotionTag,
      };
    })
    .filter((p) => p.text.length > 0)
    .slice(0, MAX_PAGES);
}

export async function handleExportStoryPdf(
  req: Request,
  deps: ExportStoryPdfDeps,
): Promise<Response> {
  const { corsHeaders } = deps;

  const json = (
    body: unknown,
    status = 200,
    extraHeaders: Record<string, string> = {},
  ): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        ...extraHeaders,
      },
    });

  const friendly = (
    code: string,
    status = 400,
    extra: Record<string, unknown> = {},
  ): Response => json({ success: false, error: code, ...extra }, status);

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return friendly("method_not_allowed", 405);
  }

  // 1. Strict authentication BEFORE parsing body or instantiating service-role client.
  const token = extractBearerToken(req.headers.get("Authorization"));
  if (!token) {
    return friendly("unauthorized", 401);
  }

  const anonKey = (deps.supabaseAnonKey ?? "").trim();
  if (anonKey.length > 0 && timingSafeEqual(token, anonKey)) {
    return friendly("unauthorized", 401);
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
    return friendly("unauthorized", 401);
  }

  // 2. Parse & validate request body.
  let payload: ExportPdfRequest;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return friendly("invalid_json", 400);
    }
    payload = parsed as ExportPdfRequest;
  } catch {
    return friendly("invalid_json", 400);
  }

  const rawStoryId =
    payload.story_id !== undefined && payload.story_id !== null
      ? payload.story_id
      : payload.storyId;
  let storyId: string | null = null;
  if (rawStoryId !== undefined && rawStoryId !== null && rawStoryId !== "") {
    if (typeof rawStoryId !== "string") {
      return friendly("invalid_story_id", 400);
    }
    const trimmedStoryId = rawStoryId.trim();
    if (!SAFE_STORY_ID_RE.test(trimmedStoryId)) {
      return friendly("invalid_story_id", 400);
    }
    storyId = trimmedStoryId;
  }

  const skipImages = payload.skipImages === true;
  const maxImages =
    typeof payload.maxImages === "number" && Number.isFinite(payload.maxImages)
      ? Math.max(0, Math.min(MAX_IMAGES, Math.floor(payload.maxImages)))
      : MAX_IMAGES;

  // 3. Per-user rate limit.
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

  // 5. UNCONDITIONAL paid-feature entitlement & privileged-role check.
  //    Never skipped when caller supplies a non-empty `pages` array.
  const [{ data: paidRaw, error: gateErr }, { data: adminRaw, error: roleErr }] =
    await Promise.all([
      admin.rpc("has_paid_feature", { _user_id: userId, _feature: "pdf" }),
      admin.rpc("has_role", { _user_id: userId, _role: "admin" }),
    ]);

  const isAdmin = !roleErr && adminRaw === true;
  const paidAllowed = !gateErr && paidRaw === true;

  // Production parity (864780c): fail closed with 503 when either check
  // errors, and deny unpaid callers with 403 before any export work.
  if (gateErr || roleErr) {
    return friendly("subscription_check_failed", 503);
  }
  if (!paidAllowed && !isAdmin) {
    return json(
      {
        success: false,
        error: "subscription_required",
        feature: "pdf",
        blocked: true,
      },
      403,
    );
  }

  let title = normalizeText(payload.title) || "My Story";
  let language = (
    typeof payload.language === "string" && payload.language.trim()
      ? payload.language.trim()
      : "en"
  )
    .toLowerCase()
    .slice(0, 10);
  const clientPages = normalizePages(payload.pages);
  const hasClientPages = clientPages.length > 0;
  let pages: NormalizedPage[] = clientPages;
  let childId =
    typeof payload.child_id === "string" && payload.child_id.trim()
      ? payload.child_id.trim().slice(0, 64)
      : null;
  let verifiedStoryOwnerId: string | null = null;

  // 6. UNCONDITIONAL story ownership / privileged verification whenever
  //    `storyId` is supplied — independent of whether `pages` was provided.
  if (storyId) {
    const { data: story, error: storyErr } = await admin
      .from("ai_story_history")
      .select(
        "id,user_id,title,pages,generated_story,language,pdf_url,child_profile_id",
      )
      .eq("id", storyId)
      .maybeSingle();

    if (storyErr || !story) {
      return friendly("story_not_found", 404);
    }

    const ownerId =
      typeof story.user_id === "string" ? story.user_id.trim() : "";
    if (!ownerId || (ownerId !== userId && !isAdmin)) {
      return friendly("forbidden", 403);
    }
    verifiedStoryOwnerId = ownerId;

    if (!hasClientPages) {
      title = normalizeText(story.title) || title;
      language = (
        typeof story.language === "string" && story.language.trim()
          ? story.language.trim()
          : language
      )
        .toLowerCase()
        .slice(0, 10);
      childId = story.child_profile_id ?? childId;
      pages = normalizePages(story.pages);
      if (pages.length === 0) {
        const fullText = normalizeText(
          (story.generated_story as { text?: unknown } | null)?.text,
        );
        pages = fullText
          .split(/\n{2,}|(?<=[.!?؟])\s+/)
          .map((text, i) => ({
            pageNumber: i + 1,
            text,
            imageUrl: null,
            emotionTag: null,
          }))
          .filter((p) => p.text.length > 0)
          .slice(0, MAX_PAGES);
      }
    }
    // Production parity (864780c): child linkage is authoritative from the
    // saved story even when the caller supplies page text.
    childId =
      typeof story.child_profile_id === "string" ? story.child_profile_id : null;
  }

  if (!title) return friendly("title_required", 400);
  if (pages.length === 0) return friendly("pages_required", 400);
  if (pages.length > MAX_PAGES) {
    return friendly("too_many_pages", 400, { max_pages: MAX_PAGES });
  }

  const effectiveOwnerId = verifiedStoryOwnerId ?? userId;
  const trustedStoryRefs = new Set<string>();
  if (!hasClientPages && verifiedStoryOwnerId) {
    for (const p of pages) {
      if (p.imageUrl) {
        trustedStoryRefs.add(p.imageUrl);
      }
    }
  }

  const imageFetchOpts: ResolveSafeImageOptions = {
    supabaseUrl: deps.supabaseUrl,
    allowedStorageBuckets: ["story-images"],
    defaultStorageBucket: "story-images",
    extraTrustedHosts: parseTrustedImageHosts(deps.extraTrustedImageHosts),
    maxBytes: deps.maxImageBytes ?? MAX_IMAGE_BYTES,
    timeoutMs: deps.imageTimeoutMs ?? IMAGE_FETCH_TIMEOUT_MS,
    fetchFn: deps.fetchFn,
    resolveDns: deps.resolveDns,
    requirePinnedExternalTransport: deps.requirePinnedExternalTransport,
    storage: admin.storage as unknown as StorageDeliveryBucketClient,
    storyOwnerId: effectiveOwnerId,
    storyId: storyId ?? undefined,
    allowRelativeStoragePath: true,
    allowBucketPrefixedPath: true,
    associatedWithVerifiedStoryRecord:
      !hasClientPages && Boolean(verifiedStoryOwnerId),
    trustedStoryRefs,
  };

  // 7. Fail-closed SSRF and ownership pre-validation on every caller-supplied
  //    image reference BEFORE querying/inserting any records or fetching bytes.
  if (!skipImages && hasClientPages) {
    for (const p of pages) {
      if (!p.imageUrl) continue;
      const check = prevalidateStoryImageRef(p.imageUrl, imageFetchOpts);
      if (check.ok === false) {
        return friendly("invalid_image_url", 400, { reason: check.reason });
      }
    }
  }

  // 8. Attach persisted illustrations for saved stories (scoped to verified story owner).
  if (storyId && verifiedStoryOwnerId && !skipImages && pages.some((p) => !p.imageUrl)) {
    const { data: illus, error: illusErr } = await admin
      .from("generated_illustrations")
      .select("page_index,image_url,status")
      .eq("story_id", storyId)
      .eq("user_id", verifiedStoryOwnerId)
      .eq("status", "ready");
    if (!illusErr && Array.isArray(illus)) {
      const byIndex = new Map<number, string>();
      for (const row of illus) {
        const idx = Number(row.page_index);
        const url =
          typeof row.image_url === "string" ? row.image_url.trim() : "";
        if (Number.isFinite(idx) && url) {
          byIndex.set(idx, url);
          trustedStoryRefs.add(url);
        }
      }
      pages = pages.map((p) =>
        p.imageUrl ? p : { ...p, imageUrl: byIndex.get(p.pageNumber) ?? null },
      );
    }
  }

  if (storyId && !skipImages) {
    const readyCount = pages.filter((p) => !!p.imageUrl).length;
    if (readyCount !== pages.length) {
      return friendly("illustrations_not_ready", 409, {
        ready: readyCount,
        total: pages.length,
      });
    }
  }

  // 9. Resolve trusted images safely via authenticated private Storage `.download()`
  //    or SSRF-/DNS-validated HTTPS fetch, with redirect blocking, timeout, MIME
  //    check, and per-image + total byte budgets BEFORE inserting export rows.
  let embedded = 0;
  let embeddedBytes = 0;
  const renderedPages: Array<NormalizedPage & { image: EmbeddedPageImage | null }> = [];

  for (const p of pages) {
    let image: EmbeddedPageImage | null = null;
    if (
      p.imageUrl &&
      !skipImages &&
      embedded < maxImages &&
      embeddedBytes < MAX_TOTAL_IMAGE_BYTES
    ) {
      const remainingBudget = MAX_TOTAL_IMAGE_BYTES - embeddedBytes;
      const perImageLimit = Math.min(
        imageFetchOpts.maxBytes ?? MAX_IMAGE_BYTES,
        remainingBudget,
      );
      const fetched = await resolveSafeStoryImageBytes(p.imageUrl, {
        ...imageFetchOpts,
        maxBytes: perImageLimit,
      });
      if (fetched.ok === true) {
        image = { bytes: fetched.bytes, format: fetched.format };
        embedded++;
        embeddedBytes += fetched.bytes.byteLength;
      } else if (
        fetched.ok === false &&
        hasClientPages &&
        (fetched.reason === "unsafe_redirect" ||
          fetched.reason === "private_or_ip_host_blocked" ||
          fetched.reason === "dns_rebinding_blocked" ||
          fetched.reason === "connection_target_unpinned" ||
          fetched.reason === "untrusted_image_host" ||
          fetched.reason === "untrusted_storage_path" ||
          fetched.reason === "untrusted_storage_bucket" ||
          fetched.reason === "unsupported_url_scheme" ||
          fetched.reason === "cross_user_storage_object_blocked" ||
          fetched.reason === "unowned_or_unassociated_media" ||
          fetched.reason === "path_traversal_blocked")
      ) {
        return friendly("invalid_image_url", 400, { reason: fetched.reason });
      }
    }
    renderedPages.push({ ...p, image });
  }

  const childName =
    typeof payload.child_name === "string" && payload.child_name.trim()
      ? payload.child_name.trim().slice(0, 80)
      : null;
  const themeColor =
    typeof payload.theme_color === "string" && payload.theme_color.trim()
      ? payload.theme_color.trim().slice(0, 40)
      : null;
  const emotionTags = Array.isArray(payload.emotion_tags)
    ? payload.emotion_tags
        .filter((t): t is string => typeof t === "string")
        .slice(0, 10)
    : [];

  // 10. Create export audit row (scoped to verified authenticated actor).
  const { data: exportRow, error: insertErr } = await admin
    .from("exports")
    .insert({
      user_id: userId,
      story_id: storyId,
      child_id: childId,
      type: "pdf",
      language,
      status: "generating",
      metadata: { title, child_name: childName, emotion_tags: emotionTags },
      pdf_metadata: { page_count: pages.length, theme_color: themeColor },
    })
    .select("id")
    .single();

  if (insertErr || !exportRow?.id) {
    return friendly("db_insert_failed", 500);
  }
  const exportId = String(exportRow.id);
  const getNow = deps.now ?? (() => new Date());

  try {
    const pdfBytes = await deps.renderPdf({
      title,
      childName,
      pages: renderedPages,
    });

    const filename = `${slug(title)}.pdf`;
    const objectPath = `${userId}/${exportId}.pdf`;
    const nowDate = getNow();
    const expiresAt = new Date(
      nowDate.getTime() + SIGNED_URL_TTL_SECONDS * 1000,
    ).toISOString();

    const upload = await admin.storage
      .from(PDF_BUCKET)
      .upload(objectPath, pdfBytes, {
        contentType: "application/pdf",
        upsert: true,
      });
    if (upload.error) {
      await admin
        .from("exports")
        .update({ status: "failed", error_message: upload.error.message })
        .eq("id", exportId);
      return friendly("storage_upload_failed", 500);
    }

    const signed = await admin.storage
      .from(PDF_BUCKET)
      .createSignedUrl(objectPath, SIGNED_URL_TTL_SECONDS, {
        download: filename,
      });
    if (signed.error || !signed.data?.signedUrl) {
      await admin
        .from("exports")
        .update({
          status: "failed",
          error_message: signed.error?.message ?? "sign_failed",
        })
        .eq("id", exportId);
      return friendly("sign_url_failed", 500);
    }

    const publicUrl = signed.data.signedUrl;
    await admin
      .from("exports")
      .update({
        status: "ready",
        file_path: objectPath,
        signed_url: publicUrl,
        file_size: pdfBytes.byteLength,
        provider: "local",
        expires_at: expiresAt,
        pdf_metadata: {
          page_count: pages.length,
          theme_color: themeColor,
          embedded_images: embedded,
        },
      })
      .eq("id", exportId);

    // Scoped update to `ai_story_history`: ONLY runs when `storyId` ownership
    // was verified, AND double-scoped by both `id` and `verifiedStoryOwnerId`.
    if (storyId && verifiedStoryOwnerId) {
      await admin
        .from("ai_story_history")
        .update({
          pdf_url: publicUrl,
          updated_at: nowDate.toISOString(),
        })
        .eq("id", storyId)
        .eq("user_id", verifiedStoryOwnerId);
    }

    await admin.from("export_logs").insert({
      export_id: exportId,
      user_id: userId,
      action: "generated",
      details: {
        provider: "local",
        bytes: pdfBytes.byteLength,
        page_count: pages.length,
        embedded_images: embedded,
      },
    });

    if (storyId && verifiedStoryOwnerId && embedded === pages.length) {
      try {
        const { data: existing } = await admin
          .from("user_notifications")
          .select("id")
          .eq("user_id", verifiedStoryOwnerId)
          .eq("kind", "story_ready")
          .contains("metadata", { story_id: storyId })
          .limit(1);
        if (!existing || existing.length === 0) {
          await admin.from("user_notifications").insert({
            user_id: verifiedStoryOwnerId,
            kind: "story_ready",
            severity: "success",
            title: "قصتك المصورة جاهزة! Your illustrated story is ready",
            message: `${title} — القصة و${pages.length} صور وملف PDF جاهزة. Story, pictures and PDF are ready.`,
            metadata: {
              story_id: storyId,
              open_url: `/my-stories/${storyId}`,
              pdf_url: `/my-stories/${storyId}?download=pdf`,
            },
          });
        }
      } catch {
        /* non-blocking notification */
      }
    }

    return json({
      success: true,
      export_id: exportId,
      download_url: publicUrl,
      preview_url: publicUrl,
      file_name: filename,
      file_size: pdfBytes.byteLength,
      page_count: pages.length,
      provider: "local",
      expires_at: expiresAt,
    });
  } catch (err) {
    await admin
      .from("exports")
      .update({
        status: "failed",
        error_message: String((err as Error)?.message ?? "render_failed").slice(
          0,
          500,
        ),
      })
      .eq("id", exportId);
    return friendly("pdf_render_failed", 500);
  }
}
