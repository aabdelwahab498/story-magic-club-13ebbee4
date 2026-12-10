/**
 * n8n-story-generate — DISABLED (fail closed, Task 2F-1D-D).
 *
 * The owner has explicitly confirmed that n8n integration is not required.
 * This unauthenticated endpoint previously read `n8n_integration_settings` and
 * `n8n_integration_secrets` via service role and issued arbitrary outbound
 * webhook POST requests, and has zero active callers in `src/` or `backend-core/`.
 *
 * Every request now receives HTTP 410 Gone with zero imports, zero secret/env
 * reads, zero database access, and zero outbound network calls.
 *
 * PRODUCTION DECOMMISSIONING STILL REQUIRED:
 *   1. Undeploy / delete `n8n-story-generate` in Supabase.
 */
export function handleN8nStoryGenerate(_req: Request): Response {
  return new Response(
    JSON.stringify({
      error: "gone",
      message: "Legacy n8n story generation endpoint has been permanently disabled.",
    }),
    {
      status: 410,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      },
    },
  );
}

export const handleRequest = handleN8nStoryGenerate;
