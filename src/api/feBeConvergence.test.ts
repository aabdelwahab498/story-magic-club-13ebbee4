import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import MockAdapter from 'axios-mock-adapter';

const invoke = vi.fn();
const fetchSpy = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok-123' } } }) },
    storage: { from: () => ({}) },
  },
}));

import { axiosInstance } from './client';
import { createCheckout } from './billing.api';
import { requestCanonicalNarration } from './audio.api';
import { exportStoryPdf as selExportPdf } from '@/lib/selStoryApi';
import { exportStoryPdf as dlExportPdf, exportStoryAudio } from '@/lib/storyDownloads';
import { generateStoryMp3 } from '@/lib/storyTtsApi';
import { exportStoryAsAudio } from '@/lib/storyExportApi';

const EDGE = ['export-story-pdf', 'narrate-story-full', 'narrate-story-edge', 'export-story-audio'];
const edgeCalls = () => invoke.mock.calls.map((c) => c[0]).filter((n) => EDGE.includes(n));

describe('FE→BE convergence: PDF / audio / checkout', () => {
  let mock: MockAdapter;
  beforeEach(() => {
    mock = new MockAdapter(axiosInstance);
    invoke.mockReset();
    fetchSpy.mockReset();
    vi.stubGlobal('fetch', fetchSpy);
  });
  afterEach(() => {
    mock.reset();
    vi.unstubAllGlobals();
  });

  it('PDF (selStoryApi + storyDownloads) uses Backend Core, waits for illustrations, never Edge', async () => {
    let n = 0;
    mock.onPost('/stories/s1/export/pdf').reply(() =>
      ++n === 1 ? [200, { status: 'WAITING_FOR_ILLUSTRATIONS' }] : [200, { download_url: 'https://x/s1.pdf' }],
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await expect(selExportPdf('s1', { force: true })).resolves.toBe('https://x/s1.pdf');
    await expect(dlExportPdf('s1')).resolves.toBe('https://x/s1.pdf');
    vi.useRealTimers();
    expect(edgeCalls()).toEqual([]);
    expect(mock.history.post[0].headers?.Authorization).toBe('Bearer tok-123');
  });

  it('PDF failure surfaces an error, no Edge fallback', async () => {
    mock.onPost('/stories/s1/export/pdf').reply(500);
    await expect(selExportPdf('s1')).rejects.toBeTruthy();
    expect(edgeCalls()).toEqual([]);
  });

  it('Audio: POST then polls canonical state to COMPLETED', async () => {
    const states = [{ status: 'NONE' }, { status: 'PROCESSING' }, { status: 'COMPLETED', audioUrl: 'https://a/1.mp3' }];
    mock.onGet('/media/stories/s1/audio').reply(() => [200, states.shift()]);
    mock.onPost('/media/stories/s1/audio').reply(202, { status: 'PENDING' });
    await expect(requestCanonicalNarration('s1', { intervalMs: 1 })).resolves.toBe('https://a/1.mp3');
    expect(mock.history.post.map((r) => r.url)).toEqual(['/media/stories/s1/audio']);
    expect(mock.history.get.length).toBe(3);
  });

  it('Audio retry: FAILED state calls the retry endpoint', async () => {
    const states = [{ status: 'FAILED' }, { status: 'COMPLETED', audioUrl: 'https://a/2.mp3' }];
    mock.onGet('/media/stories/s2/audio').reply(() => [200, states.shift()]);
    mock.onPost('/media/stories/s2/audio/retry').reply(202, {});
    await expect(requestCanonicalNarration('s2', { intervalMs: 1 })).resolves.toBe('https://a/2.mp3');
    expect(mock.history.post.map((r) => r.url)).toEqual(['/media/stories/s2/audio/retry']);
  });

  it('Audio adapters with storyId never call narration Edge Functions', async () => {
    mock.onGet('/media/stories/s3/audio').reply(200, { status: 'COMPLETED', audioUrl: 'https://a/3.mp3' });
    await expect(exportStoryAudio('s3')).resolves.toBe('https://a/3.mp3');
    const r = await generateStoryMp3({ text: 'hi', language: 'en', storyId: 's3' });
    expect(r.url).toBe('https://a/3.mp3');
    const e = await exportStoryAsAudio({ storyId: 's3', title: 'T', fullText: 'x', language: 'en' } as never);
    expect(e.downloadUrl).toBe('https://a/3.mp3');
    expect(edgeCalls()).toEqual([]);
  });

  it('Checkout uses central client /billing/checkout with central auth, not Supabase functions', async () => {
    mock.onPost('/billing/checkout').reply(200, { checkoutUrl: 'https://pay/x' });
    await expect(createCheckout('parent')).resolves.toEqual({ checkoutUrl: 'https://pay/x' });
    const req = mock.history.post[0];
    expect(JSON.parse(req.data)).toEqual({ planId: 'parent' });
    expect(req.headers?.Authorization).toBe('Bearer tok-123');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(String(axiosInstance.defaults.baseURL)).toContain('najmah-api.nextnext-gen.com/api/v2');
  });
});
