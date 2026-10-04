import {
  extractStoryAudioPath,
  isStoryAudioPath,
  signStoryAudio,
  STORY_AUDIO_SIGNED_URL_TTL_SECONDS,
} from './story-audio-storage.js';

const BASE = 'https://obafpnloxexvyiodpsxz.supabase.co/storage/v1/object';
const PATH =
  '5ca24009-8dc0-4d8a-b65a-cdadfc25da5d/8d313dd51df0298e2fa0b570fd75e393d44e027fac7a30166e201c0531ed7c5f.mp3';

function fakeAdmin(result: { signedUrl?: string; error?: unknown }) {
  const calls: Array<{ bucket: string; path: string; ttl: number }> = [];
  const admin = {
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: async (path: string, ttl: number) => {
          calls.push({ bucket, path, ttl });
          return result.error
            ? { data: null, error: result.error }
            : { data: { signedUrl: result.signedUrl }, error: null };
        },
      }),
    },
  } as any;
  return { admin, calls };
}

describe('story-audio-storage', () => {
  it('accepts <userId>/<file>.mp3', () => {
    expect(isStoryAudioPath(PATH)).toBe(true);
  });

  it('rejects malformed and traversal paths', () => {
    expect(isStoryAudioPath('not-a-uuid/file.mp3')).toBe(false);
    expect(isStoryAudioPath(`${PATH.split('/')[0]}/../x.mp3`)).toBe(false);
    expect(isStoryAudioPath(`${PATH.split('/')[0]}//x.mp3`)).toBe(false);
    expect(isStoryAudioPath(`${PATH.split('/')[0]}/sub/x.mp3`)).toBe(false);
    expect(isStoryAudioPath(`${PATH.split('/')[0]}/x.wav`)).toBe(false);
  });

  it('derives the path from a legacy public URL', () => {
    expect(extractStoryAudioPath(`${BASE}/public/story-audio/${PATH}`)).toBe(PATH);
  });

  it('derives the path from a signed URL', () => {
    expect(extractStoryAudioPath(`${BASE}/sign/story-audio/${PATH}?token=abc`)).toBe(PATH);
  });

  it('ignores other buckets', () => {
    expect(extractStoryAudioPath(`${BASE}/public/story-images/${PATH}`)).toBeNull();
  });

  it('signs with a 3600 second TTL', async () => {
    const { admin, calls } = fakeAdmin({ signedUrl: `${BASE}/sign/story-audio/${PATH}?token=t` });
    const r = await signStoryAudio(admin, `${BASE}/public/story-audio/${PATH}`);
    expect(STORY_AUDIO_SIGNED_URL_TTL_SECONDS).toBe(3600);
    expect(calls).toEqual([{ bucket: 'story-audio', path: PATH, ttl: 3600 }]);
    expect(r).toEqual({ storagePath: PATH, audioUrl: `${BASE}/sign/story-audio/${PATH}?token=t` });
  });

  it('returns null url when signing fails', async () => {
    const { admin } = fakeAdmin({ error: new Error('x') });
    expect(await signStoryAudio(admin, PATH)).toEqual({ storagePath: PATH, audioUrl: null });
  });
});
