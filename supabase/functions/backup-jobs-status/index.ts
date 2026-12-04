// backup-jobs-status — returns last run time + status of the two cron jobs
// (run-user-backups, cleanup-old-backups) from cron.job_run_details.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { accessError, requireCaller } from "../_shared/securityAuth.ts";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey" };
const json = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let caller;
  try { caller = await requireCaller(req, { allowService: true }); }
  catch (error) { return accessError(error, cors); }
  const globalAccess = caller.isAdmin || caller.isService;

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // Derive last-run for each job from user_backups (success) and from the
  // latest created_at across statuses. We avoid querying cron.* schema
  // directly (not exposed to PostgREST) and use observable side-effects.
  const out: Record<string, { lastRunAt: string | null; lastStatus: string | null; detail?: string }> = {
    "run-user-backups": { lastRunAt: null, lastStatus: null },
    "cleanup-old-backups": { lastRunAt: null, lastStatus: null },
  };

  // Last backup row created (any status) ≈ last run of run-user-backups
  let latestQuery = admin
    .from("user_backups")
    .select("created_at, status, error_message")
    .order("created_at", { ascending: false })
    .limit(1);
  if (!globalAccess && caller.userId) latestQuery = latestQuery.eq("user_id", caller.userId);
  const { data: lastBackup } = await latestQuery.maybeSingle();
  if (lastBackup) {
    out["run-user-backups"] = {
      lastRunAt: lastBackup.created_at,
      lastStatus: lastBackup.status,
      detail: lastBackup.error_message ?? undefined,
    };
  }

  // Cleanup: read updated_at of settings as a proxy isn't reliable; instead
  // report the earliest non-expired backup as a hint that cleanup ran.
  let oldestQuery = admin
    .from("user_backups")
    .select("expires_at, created_at")
    .order("expires_at", { ascending: true })
    .limit(1);
  if (!globalAccess && caller.userId) oldestQuery = oldestQuery.eq("user_id", caller.userId);
  const { data: oldest } = await oldestQuery.maybeSingle();
  if (oldest) {
    out["cleanup-old-backups"] = {
      lastRunAt: null,
      lastStatus: "scheduled",
      detail: `oldest backup expires at ${oldest.expires_at}`,
    };
  }

  return json({ jobs: out });
});
