import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Private story-audio contract (Phase 4C1).
 * Object path: <userId>/<filename>.mp3
 * Historical ai_story_history.audio_url values are permanent public URLs; they are
 * not rewritten — the object path is derived from them and re-signed on read.
 */
export const STORY_AUDIO_BUCKET = 'story-audio';
export const STORY_AUDIO_SIGNED_URL_TTL_SECONDS = 60 * 60;

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const AUDIO_PATH_RE = new RegExp(`^${UUID}/[A-Za-z0-9._-]{1,200}\\.mp3$`);

export function isStoryAudioPath(path: string | null | undefined): boolean {
  if (!path || path.includes('..') || path.includes('//')) return false;
  return AUDIO_PATH_RE.test(path);
}

/** Derives the object path from a plain path, public URL, or signed URL. */
export function extractStoryAudioPath(value: string | null | undefined): string | null {
  if (!value) return null;
  if (isStoryAudioPath(value)) return value;
  const m = value.match(
    /\/storage\/v1\/object\/(?:public|sign|authenticated)\/story-audio\/([^?#]+)/,
  );
  if (!m) return null;
  let path: string;
  try {
    path = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  return isStoryAudioPath(path) ? path : null;
}

/**
 * Returns a fresh signed URL for stored narration. Non-storage (external) URLs are
 * returned unchanged; unresolvable storage URLs or signing failures yield null.
 */
export async function signStoryAudio(
  admin: SupabaseClient,
  value: string | null | undefined,
  ttlSeconds: number = STORY_AUDIO_SIGNED_URL_TTL_SECONDS,
): Promise<{ storagePath: string | null; audioUrl: string | null }> {
  const storagePath = extractStoryAudioPath(value);
  if (!storagePath) {
    const external = value && /^https?:\/\//.test(value) && !value.includes('/storage/v1/object/') ? value : null;
    return { storagePath: null, audioUrl: external };
  }
  const { data, error } = await admin.storage
    .from(STORY_AUDIO_BUCKET)
    .createSignedUrl(storagePath, ttlSeconds);
  if (error || !data?.signedUrl) return { storagePath, audioUrl: null };
  return { storagePath, audioUrl: data.signedUrl };
}
