import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { AUDIO_SIGNED_URL_TTL_SECONDS, resolveAudioDelivery } from "./service.ts";

const PATH = "5ca24009-8dc0-4d8a-b65a-cdadfc25da5d/abc.mp3";

function fake(isPublic: boolean, signFails = false) {
  const calls: { ttl?: number } = {};
  const admin = {
    storage: {
      getBucket: async () => ({ data: { public: isPublic }, error: null }),
      from: () => ({
        getPublicUrl: (p: string) => ({ data: { publicUrl: `https://x/object/public/story-audio/${p}` } }),
        createSignedUrl: async (p: string, ttl: number) => {
          calls.ttl = ttl;
          return signFails
            ? { data: null, error: new Error("nope") }
            : { data: { signedUrl: `https://x/object/sign/story-audio/${p}?token=t` }, error: null };
        },
      }),
    },
  } as never;
  return { admin, calls };
}

Deno.test("public bucket returns public URL and storagePath", async () => {
  const r = await resolveAudioDelivery(fake(true).admin, PATH);
  assertEquals(r, { audioUrl: `https://x/object/public/story-audio/${PATH}`, path: PATH, storagePath: PATH, bucketPublic: true });
});

Deno.test("private bucket returns 3600s signed URL", async () => {
  const f = fake(false);
  const r = await resolveAudioDelivery(f.admin, PATH);
  assertEquals(AUDIO_SIGNED_URL_TTL_SECONDS, 3600);
  assertEquals(f.calls.ttl, 3600);
  assertEquals(r.audioUrl, `https://x/object/sign/story-audio/${PATH}?token=t`);
  assertEquals(r.storagePath, PATH);
  assertEquals(r.bucketPublic, false);
});

Deno.test("private bucket signing failure throws", async () => {
  await assertRejects(() => resolveAudioDelivery(fake(false, true).admin, PATH));
});
