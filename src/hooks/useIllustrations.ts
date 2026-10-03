import { useQuery } from '@tanstack/react-query';
import { fetchIllustrations, IllustrationJobResponse } from '../api/illustrations.api';

/**
 * Backend Core `GET /media/stories/:id/illustrations` is the only source of
 * illustration URLs (fresh signed URLs for the owner). Do not read storage
 * URLs directly from database tables.
 */
export const useIllustrations = (storyId: string, activelyGenerating = false) => {
  return useQuery<IllustrationJobResponse>({
    queryKey: ['illustrations', storyId],
    queryFn: () =>
      fetchIllustrations(storyId).catch((): IllustrationJobResponse => ({
        jobStatus: 'NONE',
        totalPages: 0,
        completedPages: 0,
        failedPages: 0,
        illustrations: [],
      })),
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
