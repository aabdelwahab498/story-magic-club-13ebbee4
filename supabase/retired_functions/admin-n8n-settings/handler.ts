/**
 * admin-n8n-settings — DISABLED (fail closed, Task 2F-1D-D).
 *
 * The owner has explicitly confirmed that n8n integration is not required.
 * This endpoint previously exposed SSRF via admin webhook test requests,
 * read/wrote `n8n_integration_settings` and `n8n_integration_secrets`, and
 * has zero active callers in `src/` or `backend-core/`.
 *
 * Every request now receives HTTP 410 Gone with zero imports, zero secret/env
 * reads, zero database access, and zero outbound network calls.
 *
 * PRODUCTION DECOMMISSIONING STILL REQUIRED:
 *   1. Undeploy / delete `admin-n8n-settings` in Supabase.
 *   2. Remove any residual `N8N_WEBHOOK_URL` / `N8N_WEBHOOK_SECRET` secrets.
 */
export function handleAdminN8nSettings(_req: Request): Response {
  return new Response(
    JSON.stringify({
      error: "gone",
      message: "Legacy n8n admin settings endpoint has been permanently disabled.",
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

export const handleRequest = handleAdminN8nSettings;
