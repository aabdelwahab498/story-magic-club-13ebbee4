import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Private story-images contract (Phase 4B1 / 4B1.1).
 * Canonical object path: stories/<storyId>/illustrations/page-<n>.<ext>
 * Legacy object path (read-only, not migrated): <userId>/<storyId>/page-<n>.<ext>
 * Persist `storagePath`; never treat a stored public URL as permanent authority.
 * Callers render/export via a fresh short-lived signed URL.
 */
export const STORY_IMAGES_BUCKET = 'story-images';
export const STORY_IMAGE_SIGNED_URL_TTL_SECONDS = 60 * 60;

const CANONICAL_RE = /^stories\/[A-Za-z0-9_-]{1,128}\/illustrations\/[^/]+$/;
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const LEGACY_RE = new RegExp(`^${UUID}/${UUID}/[^/]+$`);

export function isLegacyStoryImagePath(path: string | null | undefined): boolean {
  return !!path && !path.includes('..') && LEGACY_RE.test(path);
}

/** True for canonical OR legacy story-image object paths. */
export function isCanonicalStoryImagePath(path: string | null | undefined): boolean {
  if (!path || path.includes('..')) return false;
  return CANONICAL_RE.test(path) || LEGACY_RE.test(path);
}

/** Derives the object path from a legacy public/signed Supabase Storage URL. */
export function extractStoryImagePath(url: string | null | undefined): string | null {
  if (!url) return null;
  if (isCanonicalStoryImagePath(url)) return url;
  const m = url.match(
    /\/storage\/v1\/object\/(?:public|sign|authenticated)\/story-images\/([^?#]+)/,
  );
  if (!m) return null;
  let path: string;
  try {
    path = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  return isCanonicalStoryImagePath(path) ? path : null;
}

export function resolveStoryImagePath(page: {
  storagePath?: string | null;
  imageUrl?: string | null;
}): string | null {
  if (page.storagePath && isCanonicalStoryImagePath(page.storagePath)) return page.storagePath;
  return extractStoryImagePath(page.imageUrl);
}

/**
 * Returns a fresh signed URL for the page image. Non-storage (external) URLs are
 * returned unchanged for backward compatibility; unresolvable entries yield null.
 */
export async function signStoryImage(
  admin: SupabaseClient,
  page: { storagePath?: string | null; imageUrl?: string | null },
  ttlSeconds = STORY_IMAGE_SIGNED_URL_TTL_SECONDS,
): Promise<{ storagePath: string | null; imageUrl: string | null }> {
  const storagePath = resolveStoryImagePath(page);
  if (!storagePath) {
    const external = page.imageUrl && !page.imageUrl.includes('/storage/v1/object/') ? page.imageUrl : null;
    return { storagePath: null, imageUrl: external };
  }
  const { data, error } = await admin.storage
    .from(STORY_IMAGES_BUCKET)
    .createSignedUrl(storagePath, ttlSeconds);
  if (error || !data?.signedUrl) return { storagePath, imageUrl: null };
  return { storagePath, imageUrl: data.signedUrl };
}
