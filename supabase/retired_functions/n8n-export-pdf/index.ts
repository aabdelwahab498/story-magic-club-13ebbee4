// n8n-export-pdf — DISABLED. Fails closed with HTTP 410 for every request.
// Legacy n8n PDF export is unused and has been permanently disabled.
// See ./handler.ts for the production decommissioning checklist.
import { handleN8nExportPdf } from "./handler.ts";

// Edge Functions run on Deno. Type-only declaration avoids Node/browser `tsc` errors.
declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): unknown;
};

Deno.serve(handleN8nExportPdf);
