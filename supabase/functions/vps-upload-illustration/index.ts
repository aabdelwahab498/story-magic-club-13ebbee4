/**
 * vps-upload-illustration — bridge for the external Najmah VPS worker to
 * upload illustration bytes into the `story-images` bucket (public or private).
 * Canonical object `path` is the authority; `imageUrl` is legacy compatibility
 * only and is short-lived when the bucket is private (callers must sign from
 * `path` for durable access — never treat `imageUrl` as permanent authority).
 *
 * imageUrl behavior (Phase 4B1.2):
 *   - public bucket  -> getPublicUrl(path)
 *   - private bucket -> fresh signed URL, TTL 3600s (service-role client)
 *
 * Auth: dedicated shared secret header (X-Najmah-Worker-Secret). Never logged.
 */
import { createClient } from "npm:@supabase/supabase-js@2";

const BUCKET = "story-images";
const MAX_BYTES = 10 * 1024 * 1024; // matches bucket file_size_limit
const IMAGE_SIGNED_URL_TTL_SECONDS = 60 * 60; // 3600s — private-bucket imageUrl TTL
const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};
const STORY_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export { IMAGE_SIGNED_URL_TTL_SECONDS };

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

/** Minimal structural type so tests can inject a fake Supabase client. */
export interface SupabaseLike {
  storage: {
    getBucket(
      bucket: string,
    ): Promise<{
      data: { name: string; public: boolean } | null;
      error: { message: string } | null;
    }>;
    from(bucket: string): {
      upload(
        path: string,
        bytes: Uint8Array,
        opts: { contentType: string; upsert: boolean; cacheControl: string },
      ): Promise<{ error: { message: string } | null }>;
      getPublicUrl(path: string): { data: { publicUrl: string } };
      createSignedUrl(
        path: string,
        ttl: number,
      ): Promise<{
        data: { signedUrl?: string } | null;
        error: { message: string } | null;
      }>;
    };
  };
}

export interface BridgeDeps {
  createSupabase?: () => SupabaseLike;
}

export async function handleRequest(
  req: Request,
  deps: BridgeDeps = {},
): Promise<Response> {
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

  const supabase: SupabaseLike = deps.createSupabase
    ? deps.createSupabase()
    : (createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false } },
    ) as unknown as SupabaseLike);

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

  let imageUrl: string | null;
  if (bucket.public) {
    imageUrl = supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  } else {
    const { data: signed, error: signErr } = await supabase.storage
      .from(BUCKET)
      .createSignedUrl(path, IMAGE_SIGNED_URL_TTL_SECONDS);
    if (signErr || !signed?.signedUrl) {
      console.error("vps-upload-illustration signing failed", { storyId, pageNumber, msg: signErr?.message });
      return json(500, { ok: false, error: "IMAGE_SIGN_FAILED" });
    }
    imageUrl = signed.signedUrl;
  }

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
}

if (import.meta.main) {
  Deno.serve((req) => handleRequest(req));
}
