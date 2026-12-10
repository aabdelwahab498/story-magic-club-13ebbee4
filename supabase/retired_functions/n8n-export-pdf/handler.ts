/**
 * n8n-export-pdf — DISABLED (fail closed, Task 2F-1D-B).
 *
 * The project does not use n8n integration, and all active story PDF exports
 * use the hardened `export-story-pdf`, `export-product-story-pdf`, `trial-pdf`,
 * or Backend Core `/api/v2/stories/:id/export/pdf` pipelines.
 *
 * The legacy `n8n-export-pdf` endpoint previously performed unvalidated
 * server-side `fetch(p.illustration_url)` calls (direct SSRF), bypassed paid
 * subscription checks, accepted unverified `story_id`/`child_id` references,
 * and had zero frontend or backend callers.
 *
 * Every request now receives HTTP 410 Gone. This module intentionally:
 *   - has NO imports (no Supabase client, no pdf-lib, no service-role key),
 *   - reads NO environment variables or secrets,
 *   - makes NO network calls, reads NO request body, and accesses NO database.
 *
 * PRODUCTION DECOMMISSIONING STILL REQUIRED (not done by this source change):
 *   1. Undeploy / delete the remote `n8n-export-pdf` Edge Function in Supabase.
 *   2. Confirm no external webhook or script invokes `/functions/v1/n8n-export-pdf`.
 */
export function handleN8nExportPdf(_req: Request): Response {
  return new Response(
    JSON.stringify({
      error: "gone",
      message:
        "Legacy n8n PDF export has been permanently disabled.",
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

export const handleRequest = handleN8nExportPdf;
