import { SIGNED_BUNDLE_URL_TTL_SECONDS } from "./bundleTtl.ts";
import { SIGNED_BUNDLE_URL_TTL_SECONDS as FROM_BATCH } from "../batch-download-stories/handler.ts";

Deno.test("bundle links expire within 10 minutes and both functions share the TTL", () => {
  if (SIGNED_BUNDLE_URL_TTL_SECONDS > 600) throw new Error("bundle link TTL must be <= 600s");
  if (FROM_BATCH !== SIGNED_BUNDLE_URL_TTL_SECONDS) throw new Error("batch-download-stories must use the shared TTL");
});
