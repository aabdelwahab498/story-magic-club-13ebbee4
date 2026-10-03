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
