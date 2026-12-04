import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { AccessDenied, type VerifiedCaller } from "./securityRules.ts";

/** Authenticate before service-role access; never trust decoded caller claims. */
export async function requireCaller(
  req: Request,
  options: { allowService?: boolean; adminOnly?: boolean } = {},
): Promise<VerifiedCaller> {
  const header = req.headers.get("Authorization") ?? "";
  if (!header.startsWith("Bearer ")) throw new AccessDenied(401, "unauthorized");
  const token = header.slice(7).trim();
  if (!token) throw new AccessDenied(401, "unauthorized");
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new AccessDenied(503, "authentication_unavailable");
  // Scheduled callers must possess the actual service credential, not a
  // self-asserted role in an unverified token or a missing header.
  if (options.allowService && token === key) {
    return { userId: null, email: null, isAdmin: false, isService: true };
  }
  const admin = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) throw new AccessDenied(401, "unauthorized");
  const { data: roles, error: roleError } = await admin.from("user_roles")
    .select("role").eq("user_id", data.user.id).in("role", ["admin", "super_admin"]).limit(1);
  if (roleError) throw new AccessDenied(503, "authorization_unavailable");
  const isAdmin = Boolean(roles?.length);
  if (options.adminOnly && !isAdmin) throw new AccessDenied(403, "forbidden");
  return { userId: data.user.id, email: data.user.email ?? null, isAdmin, isService: false };
}

export function accessError(error: unknown, headers: Record<string, string>): Response {
  const known = error instanceof AccessDenied;
  return new Response(JSON.stringify({ success: false, code: known ? error.code : "internal_error" }), {
    status: known ? error.status : 500,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}