import { extractStoryImagePath, resolveStoryImagePath, signStoryImage } from './story-image-storage.js';

const P = 'stories/abc-123/illustrations/page-2.png';

describe('story-image-storage', () => {
  it('derives path from legacy public URL', () => {
    expect(extractStoryImagePath(`https://x.supabase.co/storage/v1/object/public/story-images/${P}`)).toBe(P);
  });
  it('derives path from signed URL and strips token', () => {
    expect(extractStoryImagePath(`https://x.supabase.co/storage/v1/object/sign/story-images/${P}?token=t`)).toBe(P);
  });
  it('rejects other buckets and non-canonical paths', () => {
    expect(extractStoryImagePath('https://x.supabase.co/storage/v1/object/public/audio/stories/a/illustrations/p.png')).toBeNull();
    expect(extractStoryImagePath('https://x.supabase.co/storage/v1/object/public/story-images/other/p.png')).toBeNull();
    expect(extractStoryImagePath('https://x.supabase.co/storage/v1/object/public/story-images/stories/../x/illustrations/p.png')).toBeNull();
  });
  it('prefers stored storagePath', () => {
    expect(resolveStoryImagePath({ storagePath: P, imageUrl: 'https://cdn/x.png' })).toBe(P);
  });
  it('signs from path', async () => {
    const createSignedUrl = jest.fn().mockResolvedValue({ data: { signedUrl: 'https://signed' }, error: null });
    const admin: any = { storage: { from: jest.fn(() => ({ createSignedUrl })) } };
    const r = await signStoryImage(admin, { imageUrl: `https://x/storage/v1/object/public/story-images/${P}` });
    expect(admin.storage.from).toHaveBeenCalledWith('story-images');
    expect(createSignedUrl).toHaveBeenCalledWith(P, 3600);
    expect(r).toEqual({ storagePath: P, imageUrl: 'https://signed' });
  });
  it('returns null url when signing fails', async () => {
    const admin: any = { storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: new Error('x') }) }) } };
    expect(await signStoryImage(admin, { storagePath: P })).toEqual({ storagePath: P, imageUrl: null });
  });
});

describe('story-image-storage legacy paths (4B1.1)', () => {
  const L = '2213224c-34c4-4a15-996a-84ae613d5fec/b0994a94-a0a0-4562-beeb-efbe6a9387cb/page-1.png';
  it('accepts real legacy path directly and from public/signed URLs', () => {
    expect(extractStoryImagePath(L)).toBe(L);
    expect(extractStoryImagePath(`https://x.supabase.co/storage/v1/object/public/story-images/${L}`)).toBe(L);
    expect(extractStoryImagePath(`https://x.supabase.co/storage/v1/object/sign/story-images/${L}?token=t`)).toBe(L);
  });
  it('accepts real canonical path', () => {
    const C = 'stories/023c837c-b91d-42da-977c-b110e7addefa/illustrations/page-1.jpg';
    expect(resolveStoryImagePath({ storagePath: C })).toBe(C);
  });
  it('rejects malformed legacy paths', () => {
    expect(extractStoryImagePath('not-a-uuid/b0994a94-a0a0-4562-beeb-efbe6a9387cb/p.png')).toBeNull();
    expect(extractStoryImagePath('2213224c-34c4-4a15-996a-84ae613d5fec/p.png')).toBeNull();
    expect(extractStoryImagePath('2213224c-34c4-4a15-996a-84ae613d5fec/b0994a94-a0a0-4562-beeb-efbe6a9387cb/x/p.png')).toBeNull();
  });
  it('signs legacy path', async () => {
    const createSignedUrl = jest.fn().mockResolvedValue({ data: { signedUrl: 'https://s' }, error: null });
    const admin: any = { storage: { from: jest.fn(() => ({ createSignedUrl })) } };
    expect(await signStoryImage(admin, { imageUrl: `https://x/storage/v1/object/public/story-images/${L}` })).toEqual({ storagePath: L, imageUrl: 'https://s' });
    expect(createSignedUrl).toHaveBeenCalledWith(L, 3600);
  });
});
