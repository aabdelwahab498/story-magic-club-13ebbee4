/**
 * paddle-create-catalog — DISABLED (fail closed, Task 2F-1A — Fix C4).
 *
 * Najmah uses manual payments only (`CheckoutManual.tsx` +
 * `get_manual_payment_instructions`) and has no Paddle account. The legacy
 * Paddle catalog creation endpoint had no authentication or authorization and
 * was never needed in production.
 *
 * Every request now receives HTTP 410 Gone. This module intentionally:
 *   - has NO imports (no Supabase client, no Paddle SDK/API, no secrets),
 *   - reads NO environment variables,
 *   - makes NO network calls and reads NO request body.
 *
 * PRODUCTION DECOMMISSIONING STILL REQUIRED (not done by this source change):
 *   1. Undeploy / delete the remote `paddle-create-catalog` Edge Function.
 *   2. Remove any unused `PADDLE_API_KEY`, `PADDLE_ENV`, or `PADDLE_WEBHOOK_SECRET`
 *      secrets from the Supabase project if present.
 *   3. Confirm no external cron or admin script calls this endpoint.
 * Until step 1 is done, any previously deployed version keeps running.
 */
export function handleRequest(_req: Request): Response {
  return new Response(
    JSON.stringify({
      error: "gone",
      message:
        "Paddle catalog creation has been permanently disabled. Najmah uses manual payments only.",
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
