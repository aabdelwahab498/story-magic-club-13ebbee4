/**
 * claim-admin — DISABLED (fail closed).
 *
 * This endpoint used to let any signed-in user submit an owner "master key"
 * and receive the `admin` role through a service-role insert into
 * `public.user_roles`. That self-service privilege claim has been removed.
 *
 * Every request now receives HTTP 410 Gone. This module intentionally:
 *   - has NO imports (no Supabase client, no service-role key, no secrets),
 *   - reads NO environment variables,
 *   - reads NO request body and writes NOTHING to the database.
 *
 * PRODUCTION DECOMMISSIONING STILL REQUIRED (not done by this source change):
 *   1. Undeploy / delete the remote `claim-admin` Edge Function.
 *   2. Remove the `ADMIN_MASTER_KEY` secret from the Supabase project, and
 *      rotate it if it was ever shared or reused.
 *   3. Review `public.admin_claim_attempts` for suspicious attempts.
 * Until step 1 is done, the previously deployed version keeps running.
 */
export function handleRequest(_req: Request): Response {
  return new Response(
    JSON.stringify({
      error: "gone",
      message: "Admin claiming has been permanently disabled.",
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
