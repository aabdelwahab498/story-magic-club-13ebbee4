import { useQuery } from '@tanstack/react-query';
import { fetchIllustrations, IllustrationJobResponse } from '../api/illustrations.api';
import { supabase } from '@/integrations/supabase/client';

const EMPTY: IllustrationJobResponse = {
  jobStatus: 'NONE',
  totalPages: 0,
  completedPages: 0,
  failedPages: 0,
  illustrations: [],
};

const STORY_IMAGES_MARKER = '/story-images/';

/** Extract the object path from a stored story-images URL or plain path. */
export const legacyStoryImagePath = (url: string | null | undefined): string | null => {
  if (!url) return null;
  const idx = url.indexOf(STORY_IMAGES_MARKER);
  const raw = idx >= 0 ? url.slice(idx + STORY_IMAGES_MARKER.length) : url;
  const path = decodeURIComponent(raw.split('?')[0]);
  if (!path || /^https?:/i.test(path) || path.includes('..') || path.includes('//')) return null;
  return path;
};

/**
 * Pictures made by the older illustration pipeline live only in
 * `generated_illustrations`. The bucket is private, so we sign each stored
 * path with the owner's session (storage RLS enforces ownership).
 */
const fetchLegacyIllustrations = async (storyId: string) => {
  const { data, error } = await supabase
    .from('generated_illustrations')
    .select('page_index, image_url, status')
    .eq('story_id', storyId)
    .eq('status', 'ready');
  if (error || !data?.length) return [];
  const rows = data
    .map((r) => ({ pageNumber: r.page_index as number, path: legacyStoryImagePath(r.image_url as string | null) }))
    .filter((r): r is { pageNumber: number; path: string } => typeof r.pageNumber === 'number' && !!r.path);
  if (!rows.length) return [];
  const { data: signed } = await supabase.storage
    .from('story-images')
    .createSignedUrls(rows.map((r) => r.path), 3600);
  return rows
    .map((r, i) => ({ pageNumber: r.pageNumber, imageUrl: signed?.[i]?.signedUrl ?? '', status: 'COMPLETED' }))
    .filter((r) => !!r.imageUrl);
};

const mergeLegacy = async (storyId: string, base: IllustrationJobResponse): Promise<IllustrationJobResponse> => {
  const ready = new Set(
    base.illustrations.filter((i) => i.status === 'COMPLETED' && i.imageUrl).map((i) => i.pageNumber),
  );
  // Only consult legacy rows when Backend Core has no job in flight.
  if (['PENDING', 'PROCESSING', 'GENERATING'].includes(base.jobStatus)) return base;
  const legacy = (await fetchLegacyIllustrations(storyId).catch(() => [])).filter((l) => !ready.has(l.pageNumber));
  if (!legacy.length) return base;
  const illustrations = [
    ...base.illustrations.filter((i) => !legacy.some((l) => l.pageNumber === i.pageNumber)),
    ...legacy,
  ].sort((a, b) => a.pageNumber - b.pageNumber);
  const completedPages = illustrations.filter((i) => i.status === 'COMPLETED' && !!i.imageUrl).length;
  return {
    jobStatus: base.jobStatus === 'NONE' ? 'COMPLETED' : base.jobStatus,
    totalPages: Math.max(base.totalPages, illustrations.length),
    completedPages,
    failedPages: illustrations.filter((i) => i.status === 'FAILED').length,
    illustrations,
  };
};

/**
 * Backend Core `GET /media/stories/:id/illustrations` is the primary source of
 * illustration URLs (fresh signed URLs for the owner). Pages it does not know
 * about fall back to legacy `generated_illustrations` rows, re-signed here,
 * so older stories keep their pictures and are never auto-redrawn.
 */
export const useIllustrations = (storyId: string, activelyGenerating = false) => {
  return useQuery<IllustrationJobResponse>({
    queryKey: ['illustrations', storyId],
    queryFn: async () => {
      const base = await fetchIllustrations(storyId).catch((): IllustrationJobResponse => EMPTY);
      return mergeLegacy(storyId, base);
    },
    enabled: !!storyId,
    // Signed URLs expire after 1h; refresh well before that.
    staleTime: 30 * 60 * 1000,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return false;
      const isGenerating = ['PENDING', 'PROCESSING', 'GENERATING'].includes(data.jobStatus);
      return isGenerating || activelyGenerating ? 3000 : false;
    },
  });
};
