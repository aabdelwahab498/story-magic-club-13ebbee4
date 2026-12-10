/**
 * export-story-epub — pure, testable EPUB 3.0 export handler.
 *
 * Security invariants (Task 2F-1D-A):
 *   1. Enforces `POST` only (preserving `OPTIONS` CORS preflight); rejects all
 *      other HTTP methods with 405 before touching auth, body, DB, or storage.
 *   2. Authenticates the caller via `extractStrictBearerToken` +
 *      `isPublicAnonKeyToken` rejection + `verifyUserToken(token)` BEFORE
 *      parsing the request body or creating the service-role client.
 *   3. Enforces a 4 KiB payload size cap and validates `storyId` with
 *      `isSafeResourceId(storyId, 64)`.
 *   4. Enforces per-user rate limiting before creating the service-role client.
 *   5. Enforces paid-feature entitlement (`has_paid_feature(..., 'pdf')`) or
 *      verified `admin`/`owner` role via `queryUserIsAdminOrOwner(admin, userId)`
 *      (pre-Stage A and post-Stage A compatible; excludes `super_admin`).
 *      Preserves the existing `{ error: "subscription_required", feature: "pdf", blocked: true }`
 *      HTTP 200 contract for unpaid users.
 *   6. Queries `ai_story_history` and `generated_illustrations` via the
 *      service-role client AFTER authenticating the caller, enforces
 *      `story.user_id === userId || isAdminOrOwner`, scopes illustration lookups
 *      to `(story_id, story.user_id)`, and preserves storage destination
 *      ownership under `${story.user_id}/...` (never silently switching to the
 *      acting administrator's user ID).
 *   7. Fetches page illustrations exclusively through `fetchSafeImageBytes`
 *      (`_shared/safeImageFetch.ts`), blocking private/loopback/link-local/
 *      metadata IPs, non-HTTPS schemes, non-443 ports, untrusted hosts/buckets,
 *      all 3xx redirects, non-PNG/JPEG payloads (HTML/JSON/PDF/MP3/SVG),
 *      per-image byte limits (2.5 MB), and aggregate image byte limits (6 MB).
 *   8. Redacts internal errors on HTTP 500 and sets `Cache-Control: no-store`.
 */

import { isSafeUserId } from "../_shared/backupAuth.ts";
import {
  extractStrictBearerToken,
  isPublicAnonKeyToken,
  isSafeResourceId,
  queryUserIsAdminOrOwner,
  type UserRolesReadClient,
} from "../_shared/privilegedRoles.ts";
import {
  DEFAULT_IMAGE_FETCH_TIMEOUT_MS,
  DEFAULT_MAX_IMAGE_BYTES,
  parseTrustedImageHosts,
  prevalidateStoryImageRef,
  resolveSafeStoryImageBytes,
  type ResolveSafeImageOptions,
} from "../_shared/safeImageFetch.ts";
import type { StorageDeliveryBucketClient } from "../_shared/storageUrlCore.ts";

export const EPUB_BUCKET = "story-epubs";
export const EPUB_SIGNED_URL_TTL_SECONDS = 3600;
export const MAX_EPUB_PAYLOAD_BYTES = 4_096;
export const MAX_EPUB_PAGES = 30;
export const MAX_EPUB_IMAGES = 15;
export const MAX_EPUB_IMAGE_BYTES = DEFAULT_MAX_IMAGE_BYTES; // 2.5 MB per image
export const MAX_EPUB_TOTAL_IMAGE_BYTES = 6_000_000; // 6 MB total across archive
export const EPUB_IMAGE_FETCH_TIMEOUT_MS = DEFAULT_IMAGE_FETCH_TIMEOUT_MS;

export interface EpubStoryRecordRow {
  id: unknown;
  user_id: unknown;
  title?: unknown;
  pages?: unknown;
  language?: unknown;
  generated_story?: unknown;
}

export interface EpubIllustrationRecordRow {
  page_index?: unknown;
  image_url?: unknown;
  status?: unknown;
}

export interface EpubRateLimitResult {
  allowed: boolean;
  retryAfter?: number;
  reason?: string;
  status?: number;
  error?: string;
}

export interface EpubArchiveEntry {
  path: string;
  data: string | Uint8Array;
  storeUncompressed?: boolean;
}

export interface EpubAdminClient extends UserRolesReadClient {
  rpc(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<{ data: unknown; error: { message?: string } | null }>;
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

export interface ExportStoryEpubDeps {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  extraTrustedImageHosts?: string;
  corsHeaders: Record<string, string>;
  verifyUserToken: (token: string) => Promise<{ id: string } | null>;
  checkRateLimit: (userId: string) => Promise<EpubRateLimitResult>;
  /** Invoked ONLY after authentication, input validation, and rate limiting succeed. */
  createAdminClient: () => EpubAdminClient;
  /** Packs the validated EPUB 3.0 archive entries into a binary `.epub` ZIP buffer. */
  packEpubZip: (entries: EpubArchiveEntry[]) => Promise<Uint8Array>;
  fetchFn?: typeof fetch;
  resolveDns?: (hostname: string) => Promise<string[]>;
  requirePinnedExternalTransport?: boolean;
  imageTimeoutMs?: number;
  maxImageBytes?: number;
  maxTotalImageBytes?: number;
  now?: () => Date;
  randomUuid?: () => string;
}

export interface NormalizedEpubPage {
  text: string;
  image_url: string | null;
}

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function safeFilename(s: string): string {
  return (
    (s || "story").replace(/[^a-zA-Z0-9-_]+/g, "_").slice(0, 60) || "story"
  );
}

function normalizeLanguageTag(raw: unknown): string {
  const cleaned =
    typeof raw === "string" && raw.trim().length > 0
      ? raw.trim().toLowerCase()
      : "en";
  const safe = cleaned.replace(/[^a-z0-9-]/g, "").slice(0, 8);
  return safe || "en";
}

export function extractStoryPages(story: EpubStoryRecordRow): NormalizedEpubPage[] {
  let pages: NormalizedEpubPage[] = [];
  if (Array.isArray(story.pages) && story.pages.length > 0) {
    pages = story.pages
      .map((raw) => {
        const p = (raw ?? {}) as {
          text?: unknown;
          content?: unknown;
          image_url?: unknown;
          imageUrl?: unknown;
          illustration_url?: unknown;
        };
        const text = String(p.text ?? p.content ?? "").trim();
        const rawImg =
          typeof p.image_url === "string" && p.image_url.trim().length > 0
            ? p.image_url.trim()
            : typeof p.imageUrl === "string" && p.imageUrl.trim().length > 0
              ? p.imageUrl.trim()
              : typeof p.illustration_url === "string" &&
                p.illustration_url.trim().length > 0
                ? p.illustration_url.trim()
                : null;
        return { text, image_url: rawImg };
      })
      .filter((p) => p.text.length > 0)
      .slice(0, MAX_EPUB_PAGES);
  } else {
    const generated = story.generated_story as { text?: unknown } | null;
    const txt = String(generated?.text ?? "");
    pages = txt
      .split(/\n{2,}/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .slice(0, MAX_EPUB_PAGES)
      .map((t) => ({ text: t, image_url: null }));
  }
  return pages;
}

export function buildEpubArchiveEntries(args: {
  title: string;
  lang: string;
  isRtl: boolean;
  bookId: string;
  modifiedIso: string;
  pages: NormalizedEpubPage[];
  embeddedImages: Array<{
    id: string;
    fname: string;
    href: string;
    mime: "image/png" | "image/jpeg";
    pageIdx: number;
    bytes: Uint8Array;
  }>;
}): EpubArchiveEntry[] {
  const { title, lang, isRtl, bookId, modifiedIso, pages, embeddedImages } = args;
  const entries: EpubArchiveEntry[] = [];

  // 1. mimetype (must be first, uncompressed)
  entries.push({
    path: "mimetype",
    data: "application/epub+zip",
    storeUncompressed: true,
  });

  // 2. META-INF/container.xml
  entries.push({
    path: "META-INF/container.xml",
    data: `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  });

  // 3. Validated image binary files
  const imgByPage = new Map<number, { href: string }>();
  for (const img of embeddedImages) {
    entries.push({
      path: `OEBPS/images/${img.fname}`,
      data: img.bytes,
    });
    imgByPage.set(img.pageIdx, { href: img.href });
  }

  // 4. Stylesheet
  entries.push({
    path: "OEBPS/styles.css",
    data: `
body { font-family: serif; line-height: 1.7; margin: 1em; ${isRtl ? "direction: rtl; text-align: right;" : ""} }
h1 { font-size: 1.6em; text-align: center; margin: 1em 0; }
h2 { font-size: 1.2em; margin: 1.2em 0 0.4em; color: #333; }
p { margin: 0.6em 0; font-size: 1em; }
img { max-width: 100%; height: auto; display: block; margin: 1em auto; border-radius: 8px; }
.cover { text-align: center; padding: 2em 1em; }
.cover h1 { font-size: 2em; }
`,
  });

  // 5. Cover
  entries.push({
    path: "OEBPS/cover.xhtml",
    data: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${lang}" lang="${lang}">
<head><title>${escapeXml(title)}</title><link rel="stylesheet" type="text/css" href="styles.css"/></head>
<body><div class="cover"><h1>${escapeXml(title)}</h1><p>NajmaH · Starry Tales</p></div></body>
</html>`,
  });

  // 6. Chapter files
  const chapterFiles: { id: string; href: string }[] = [];
  pages.forEach((p, idx) => {
    const id = `ch-${idx + 1}`;
    const href = `${id}.xhtml`;
    const img = imgByPage.get(idx);
    const imgHtml = img
      ? `<img src="${img.href}" alt="Page ${idx + 1} illustration"/>`
      : "";
    const textHtml = escapeXml(p.text)
      .split(/\n+/)
      .map((line) => `<p>${line}</p>`)
      .join("\n");
    entries.push({
      path: `OEBPS/${href}`,
      data: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${lang}" lang="${lang}">
<head><title>Page ${idx + 1}</title><link rel="stylesheet" type="text/css" href="styles.css"/></head>
<body><h2>Page ${idx + 1}</h2>${imgHtml}${textHtml}</body>
</html>`,
    });
    chapterFiles.push({ id, href });
  });

  // 7. Nav
  const navItems = chapterFiles
    .map((c, i) => `<li><a href="${c.href}">Page ${i + 1}</a></li>`)
    .join("");
  entries.push({
    path: "OEBPS/nav.xhtml",
    data: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">
<head><title>Contents</title></head>
<body><nav epub:type="toc" id="toc"><h2>Contents</h2><ol>${navItems}</ol></nav></body>
</html>`,
  });

  // 8. OPF manifest
  const manifestItems = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>`,
    `<item id="css" href="styles.css" media-type="text/css"/>`,
    ...chapterFiles.map(
      (c) =>
        `<item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml"/>`,
    ),
    ...embeddedImages.map(
      (e) => `<item id="${e.id}" href="${e.href}" media-type="${e.mime}"/>`,
    ),
  ].join("\n    ");

  const spineItems = [
    `<itemref idref="cover"/>`,
    ...chapterFiles.map((c) => `<itemref idref="${c.id}"/>`),
  ].join("\n    ");

  entries.push({
    path: "OEBPS/content.opf",
    data: `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${lang}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${bookId}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:language>${lang}</dc:language>
    <dc:creator>NajmaH</dc:creator>
    <meta property="dcterms:modified">${modifiedIso}</meta>
  </metadata>
  <manifest>
    ${manifestItems}
  </manifest>
  <spine${isRtl ? ' page-progression-direction="rtl"' : ""}>
    ${spineItems}
  </spine>
</package>`,
  });

  return entries;
}

export async function handleExportStoryEpub(
  req: Request,
  deps: ExportStoryEpubDeps,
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
    return json({ error: "method_not_allowed" }, 405);
  }

  try {
    // 1. Authenticate caller strictly BEFORE reading body or creating service-role client.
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

    // 2. Enforce payload size cap and validate request JSON + `storyId`.
    const cl = Number(req.headers.get("content-length") || "0");
    if (Number.isFinite(cl) && cl > MAX_EPUB_PAYLOAD_BYTES) {
      return json({ error: "payload_too_large" }, 413);
    }

    let rawText = "";
    try {
      rawText = await req.text();
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    if (rawText.length > MAX_EPUB_PAYLOAD_BYTES) {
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

    const rawStoryId = parsedBody.storyId;
    if (
      rawStoryId === undefined ||
      rawStoryId === null ||
      (typeof rawStoryId === "string" && rawStoryId.trim().length === 0)
    ) {
      return json({ error: "missing_storyId" }, 400);
    }
    if (typeof rawStoryId !== "string" || !isSafeResourceId(rawStoryId.trim(), 64)) {
      return json({ error: "invalid_storyId" }, 400);
    }
    const storyId = rawStoryId.trim();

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

    // 6. Fetch story via service-role client and enforce ownership / admin-owner access
    //    BEFORE reading story content or illustrations.
    const { data: storyRow, error: sErr } = await admin
      .from("ai_story_history")
      .select("id, user_id, title, pages, language, generated_story")
      .eq("id", storyId)
      .maybeSingle();

    if (sErr || !storyRow) {
      return json({ error: "story_not_found" }, 404);
    }

    const story = storyRow as EpubStoryRecordRow;
    const storyOwnerId =
      typeof story.user_id === "string" ? story.user_id.trim() : "";
    if (!isSafeUserId(storyOwnerId)) {
      return json({ error: "story_not_found" }, 404);
    }
    if (storyOwnerId !== userId && !isAdminOrOwner) {
      return json({ error: "forbidden" }, 403);
    }

    let pages = extractStoryPages(story);
    if (pages.length === 0) {
      return json({ error: "empty_story" }, 400);
    }

    // 7. Augment with ready illustrations scoped to `(story_id, storyOwnerId)`.
    const { data: illsRaw } = await admin
      .from("generated_illustrations")
      .select("page_index,image_url,status")
      .eq("story_id", storyId)
      .eq("user_id", storyOwnerId);

    const illMap = new Map<number, string>();
    const trustedStoryRefs = new Set<string>();
    const ills = Array.isArray(illsRaw)
      ? (illsRaw as EpubIllustrationRecordRow[])
      : [];
    for (const row of ills) {
      const idx = Number(row?.page_index);
      const url =
        typeof row?.image_url === "string" ? row.image_url.trim() : "";
      if (row?.status === "ready" && Number.isFinite(idx) && url.length > 0) {
        illMap.set(idx, url);
        trustedStoryRefs.add(url);
      }
    }
    for (const p of pages) {
      if (typeof p.image_url === "string" && p.image_url.trim().length > 0) {
        trustedStoryRefs.add(p.image_url.trim());
      }
    }

    const imageFetchOpts: ResolveSafeImageOptions = {
      supabaseUrl: deps.supabaseUrl,
      allowedStorageBuckets: ["story-images"],
      defaultStorageBucket: "story-images",
      extraTrustedHosts: parseTrustedImageHosts(deps.extraTrustedImageHosts),
      maxBytes: deps.maxImageBytes ?? MAX_EPUB_IMAGE_BYTES,
      timeoutMs: deps.imageTimeoutMs ?? EPUB_IMAGE_FETCH_TIMEOUT_MS,
      fetchFn: deps.fetchFn,
      resolveDns: deps.resolveDns,
      requirePinnedExternalTransport: deps.requirePinnedExternalTransport,
      storage: admin.storage as unknown as StorageDeliveryBucketClient,
      storyOwnerId,
      storyId,
      allowRelativeStoragePath: true,
      allowBucketPrefixedPath: true,
      associatedWithVerifiedStoryRecord: true,
      trustedStoryRefs,
    };

    const hasZeroBased = illMap.has(0);
    pages = pages.map((p, idx) => {
      const fallbackIll = hasZeroBased
        ? illMap.get(idx) ?? null
        : illMap.get(idx) ?? illMap.get(idx + 1) ?? null;

      if (p.image_url) {
        const precheck = prevalidateStoryImageRef(p.image_url, imageFetchOpts);
        if (precheck.ok === true) {
          return p;
        }
        // If `story.pages[idx].image_url` is untrusted/invalid, prefer a valid
        // ready illustration from `generated_illustrations` if one exists.
        if (fallbackIll) {
          return { ...p, image_url: fallbackIll };
        }
      }
      return { ...p, image_url: p.image_url || fallbackIll || null };
    });

    // 8. Resolve page illustrations ONLY through SSRF-/DNS-/ownership-hardened
    //    `resolveSafeStoryImageBytes` (authenticated `.download()` for private
    //    `story-images`, SSRF-safe HTTPS fetch only for approved public hosts)
    //    with per-image and aggregate byte budgets. Unverified responses are
    //    never embedded into the EPUB archive.
    const maxPerImageBytes = deps.maxImageBytes ?? MAX_EPUB_IMAGE_BYTES;
    const maxTotalBytes = deps.maxTotalImageBytes ?? MAX_EPUB_TOTAL_IMAGE_BYTES;
    let totalImageBytes = 0;

    const embeddedImages: Array<{
      id: string;
      fname: string;
      href: string;
      mime: "image/png" | "image/jpeg";
      pageIdx: number;
      bytes: Uint8Array;
    }> = [];

    for (let i = 0; i < pages.length; i++) {
      const url = pages[i].image_url;
      if (!url) continue;
      if (
        embeddedImages.length >= MAX_EPUB_IMAGES ||
        totalImageBytes >= maxTotalBytes
      ) {
        break;
      }

      const remainingBudget = maxTotalBytes - totalImageBytes;
      const perImageLimit = Math.min(maxPerImageBytes, remainingBudget);
      if (perImageLimit <= 0) break;

      const fetched = await resolveSafeStoryImageBytes(url, {
        ...imageFetchOpts,
        maxBytes: perImageLimit,
      });
      if (fetched.ok === true) {
        const ext = fetched.format === "png" ? "png" : "jpg";
        const mime = fetched.format === "png" ? "image/png" : "image/jpeg";
        const fname = `page-${i + 1}.${ext}`;
        embeddedImages.push({
          id: `img-${i + 1}`,
          fname,
          href: `images/${fname}`,
          mime,
          pageIdx: i,
          bytes: fetched.bytes,
        });
        totalImageBytes += fetched.bytes.byteLength;
      }
    }

    const rawTitle =
      typeof story.title === "string" && story.title.trim().length > 0
        ? story.title.trim()
        : "Story";
    const title = rawTitle.slice(0, 200);
    const lang = normalizeLanguageTag(story.language);
    const uuidFn = deps.randomUuid ?? (() => crypto.randomUUID());
    const bookId = `urn:uuid:${uuidFn()}`;
    const isRtl = lang === "ar" || lang.startsWith("ar-");
    const nowDate = (deps.now ?? (() => new Date()))();
    const modifiedIso = nowDate.toISOString().replace(/\.\d+Z$/, "Z");

    const entries = buildEpubArchiveEntries({
      title,
      lang,
      isRtl,
      bookId,
      modifiedIso,
      pages,
      embeddedImages,
    });

    const blob = await deps.packEpubZip(entries);

    // 9. Preserve story owner storage namespace (`${storyOwnerId}/...`).
    const path = `${storyOwnerId}/${safeFilename(title)}-${storyId.slice(0, 8)}.epub`;

    const { error: upErr } = await admin.storage
      .from(EPUB_BUCKET)
      .upload(path, blob, {
        contentType: "application/epub+zip",
        upsert: true,
      });
    if (upErr) {
      return json({ error: "upload_failed" }, 500);
    }

    const { data: signed, error: signErr } = await admin.storage
      .from(EPUB_BUCKET)
      .createSignedUrl(path, EPUB_SIGNED_URL_TTL_SECONDS);
    if (signErr || !signed?.signedUrl) {
      return json({ error: "sign_failed" }, 500);
    }

    return json({
      epubUrl: signed.signedUrl,
      path,
      bytes: blob.byteLength,
      pages: pages.length,
    });
  } catch {
    return json({ error: "internal_error" }, 500);
  }
}
