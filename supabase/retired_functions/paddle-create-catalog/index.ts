// paddle-create-catalog — DISABLED. Fails closed with HTTP 410 for every request.
// Najmah uses manual payments only and has no Paddle account.
// See ./handler.ts for the production decommissioning checklist.
import { handleRequest } from "./handler.ts";

// Edge Functions run on Deno. Type-only declaration avoids Node/browser `tsc` errors.
declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): unknown;
};

Deno.serve(handleRequest);
