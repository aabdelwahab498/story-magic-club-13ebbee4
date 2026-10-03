// Phase 4B1.2 — private upload bridge compatibility tests.
// Run: deno test --allow-env --allow-net supabase/functions/vps-upload-illustration/
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  IMAGE_SIGNED_URL_TTL_SECONDS,
  handleRequest,
  type SupabaseLike,
} from "./index.ts";

const SECRET = "test-worker-secret";
const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

interface Capture {
  upload?: { path: string };
  publicUrlPath?: string;
  signed?: { path: string; ttl: number };
}

function makeClient(bucketPublic: boolean, capture: Capture): SupabaseLike {
  return {
    storage: {
      getBucket: async () => ({ data: { name: "story-images", public: bucketPublic }, error: null }),
      from: (bucket: string) => ({
        upload: async (path: string) => {
          capture.upload = { path };
          return { error: null };
        },
        getPublicUrl: (path: string) => {
          capture.publicUrlPath = path;
          return { data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/${bucket}/${path}` } };
        },
        createSignedUrl: async (path: string, ttl: number) => {
          capture.signed = { path, ttl };
          return { data: { signedUrl: `https://x.supabase.co/storage/v1/object/sign/${bucket}/${path}?token=abc` }, error: null };
        },
      }),
    },
  };
}

function makeDeps(client: SupabaseLike) {
  return { createSupabase: () => client };
}

async function runUpload(deps: { createSupabase: () => SupabaseLike }, storyId = "abc-123") {
  const req = new Request("http://localhost/vps-upload-illustration", {
    method: "POST",
    headers: {
      "x-najmah-worker-secret": SECRET,
      "x-story-id": storyId,
      "x-page-number": "1",
      "content-type": "image/png",
    },
    body: PNG_MAGIC,
  });
  return await handleRequest(req, deps);
}

Deno.test("public bucket -> imageUrl is the public URL", async () => {
  Deno.env.set("VPS_ILLUSTRATION_UPLOAD_SECRET", SECRET);
  const capture: Capture = {};
  const res = await runUpload(makeDeps(makeClient(true, capture)));
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.ok, true);
  assertEquals(body.path, "stories/abc-123/illustrations/page-1.png");
  assertEquals(body.storagePath, "stories/abc-123/illustrations/page-1.png");
  assertEquals(body.bucketPublic, true);
  assertEquals(
    body.imageUrl,
    "https://x.supabase.co/storage/v1/object/public/story-images/stories/abc-123/illustrations/page-1.png",
  );
});

Deno.test("private bucket -> imageUrl is a signed URL", async () => {
  Deno.env.set("VPS_ILLUSTRATION_UPLOAD_SECRET", SECRET);
  const capture: Capture = {};
  const res = await runUpload(makeDeps(makeClient(false, capture)));
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.ok, true);
  assertEquals(body.bucketPublic, false);
  assertEquals(
    body.imageUrl,
    "https://x.supabase.co/storage/v1/object/sign/story-images/stories/abc-123/illustrations/page-1.png?token=abc",
  );
  assertEquals(body.imageUrl!.includes("/storage/v1/object/sign/story-images/"), true);
});

Deno.test("signed URL TTL is 3600 seconds", async () => {
  Deno.env.set("VPS_ILLUSTRATION_UPLOAD_SECRET", SECRET);
  const capture: Capture = {};
  await runUpload(makeDeps(makeClient(false, capture)));
  assertEquals(IMAGE_SIGNED_URL_TTL_SECONDS, 3600);
  assertEquals(capture.signed?.ttl, 3600);
  assertEquals(capture.signed?.path, "stories/abc-123/illustrations/page-1.png");
});

Deno.test("storagePath is always returned alongside path (public and private)", async () => {
  Deno.env.set("VPS_ILLUSTRATION_UPLOAD_SECRET", SECRET);
  for (const bucketPublic of [true, false]) {
    const capture: Capture = {};
    const res = await runUpload(makeDeps(makeClient(bucketPublic, capture)));
    const body = await res.json();
    assertEquals(body.path, "stories/abc-123/illustrations/page-1.png");
    assertEquals(body.storagePath, body.path);
    assertEquals(body.bucketPublic, bucketPublic);
    assertEquals(capture.upload?.path, body.path);
  }
});

Deno.test("missing worker secret is denied (401)", async () => {
  Deno.env.set("VPS_ILLUSTRATION_UPLOAD_SECRET", SECRET);
  const req = new Request("http://localhost/vps-upload-illustration", {
    method: "POST",
    headers: { "x-story-id": "abc-123", "x-page-number": "1", "content-type": "image/png" },
    body: PNG_MAGIC,
  });
  const res = await handleRequest(req, makeDeps(makeClient(true, {})));
  assertEquals(res.status, 401);
  const body = await res.json();
  assertEquals(body.error, "MISSING_WORKER_SECRET");
});

Deno.test("invalid worker secret is denied (403)", async () => {
  Deno.env.set("VPS_ILLUSTRATION_UPLOAD_SECRET", SECRET);
  const req = new Request("http://localhost/vps-upload-illustration", {
    method: "POST",
    headers: {
      "x-najmah-worker-secret": "wrong-secret",
      "x-story-id": "abc-123",
      "x-page-number": "1",
      "content-type": "image/png",
    },
    body: PNG_MAGIC,
  });
  const res = await handleRequest(req, makeDeps(makeClient(true, {})));
  assertEquals(res.status, 403);
  const body = await res.json();
  assertEquals(body.error, "INVALID_WORKER_SECRET");
});
