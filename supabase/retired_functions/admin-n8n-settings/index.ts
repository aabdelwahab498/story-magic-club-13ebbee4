// admin-n8n-settings — DISABLED. Fails closed with HTTP 410 for every request.
// See ./handler.ts for the production decommissioning checklist.
import { handleAdminN8nSettings } from "./handler.ts";

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): unknown;
};

Deno.serve(handleAdminN8nSettings);
