// n8n-story-generate — DISABLED. Fails closed with HTTP 410 for every request.
// See ./handler.ts for the production decommissioning checklist.
import { handleN8nStoryGenerate } from "./handler.ts";

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): unknown;
};

Deno.serve(handleN8nStoryGenerate);
