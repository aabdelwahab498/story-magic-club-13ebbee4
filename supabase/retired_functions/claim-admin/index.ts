// claim-admin — DISABLED. Fails closed with HTTP 410 for every request.
// See ./handler.ts for the decommissioning checklist (remote function and
// ADMIN_MASTER_KEY secret must still be removed in production).
import { handleRequest } from "./handler.ts";

// Edge Functions run on Deno. This local type keeps the Node/browser-based
// editor and `tsc` from reporting "Cannot find name 'Deno'". Type-only: it
// emits no code and does not change runtime behaviour.
declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): unknown;
};

Deno.serve(handleRequest);
