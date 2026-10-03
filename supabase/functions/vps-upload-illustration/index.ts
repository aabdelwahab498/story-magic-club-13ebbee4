/**
 * vps-upload-illustration — bridge for the external Najmah VPS worker to
 * upload illustration bytes into the `story-images` bucket (public or private).
 * Canonical object `path` is the authority; `imageUrl` is legacy compatibility
 * only and is null once the bucket is private (callers must sign from `path`).
 * Auth: dedicated shared secret header (X-Najmah-Worker-Secret). Never logged.
 */
import { createClient } from "npm:@supabase/supabase-js@2";

const BUCKET = "story-images";
const MAX_BYTES = 10 * 1024 * 1024; // matches bucket file_size_limit
const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};
const STORY_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "content-type, x-najmah-worker-secret, x-story-id, x-page-number",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { ok: false, error: "METHOD_NOT_ALLOWED" });

  const configured = Deno.env.get("VPS_ILLUSTRATION_UPLOAD_SECRET");
  if (!configured) return json(500, { ok: false, error: "BRIDGE_SECRET_NOT_CONFIGURED" });
  const provided = req.headers.get("x-najmah-worker-secret");
  if (!provided) return json(401, { ok: false, error: "MISSING_WORKER_SECRET" });
  if (!safeEqual(provided, configured)) return json(403, { ok: false, error: "INVALID_WORKER_SECRET" });

  const storyId = (req.headers.get("x-story-id") ?? "").trim();
  if (!STORY_ID_RE.test(storyId)) return json(400, { ok: false, error: "INVALID_STORY_ID" });

  const pageRaw = (req.headers.get("x-page-number") ?? "").trim();
  if (!/^\d{1,4}$/.test(pageRaw)) return json(400, { ok: false, error: "INVALID_PAGE_NUMBER" });
  const pageNumber = Number(pageRaw);

  const contentType = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const ext = EXT[contentType];
  if (!ext) return json(400, { ok: false, error: "UNSUPPORTED_CONTENT_TYPE" });

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES) return json(413, { ok: false, error: "IMAGE_TOO_LARGE", maxBytes: MAX_BYTES });

  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength === 0) return json(400, { ok: false, error: "EMPTY_BODY" });
  if (bytes.byteLength > MAX_BYTES) return json(413, { ok: false, error: "IMAGE_TOO_LARGE", maxBytes: MAX_BYTES });

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );

  const { data: bucket, error: bucketErr } = await supabase.storage.getBucket(BUCKET);
  if (bucketErr || !bucket) {
    console.error("vps-upload-illustration bucket lookup failed", bucketErr?.message);
    return json(500, { ok: false, error: "BUCKET_LOOKUP_FAILED" });
  }

  const path = `stories/${storyId}/illustrations/page-${pageNumber}.${ext}`;
  const { error: upErr } = await supabase.storage
    .from(BUCKET)
    .upload(path, bytes, { contentType, upsert: true, cacheControl: "3600" });
  if (upErr) {
    console.error("vps-upload-illustration upload failed", { storyId, pageNumber, msg: upErr.message });
    return json(500, { ok: false, error: "STORAGE_UPLOAD_FAILED" });
  }

  const imageUrl = bucket.public
    ? supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl
    : null;
  console.log("vps-upload-illustration ok", { storyId, pageNumber, bytes: bytes.byteLength });
  return json(200, {
    ok: true,
    bucket: BUCKET,
    path,
    storagePath: path,
    bucketPublic: bucket.public,
    imageUrl,
    contentType,
  });
});
