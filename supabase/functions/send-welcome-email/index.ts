// Sends the branded "Welcome to NajmaH" email to the SIGNED-IN user's own
// confirmed address, once per user. See ./handler.ts for the rules.
// Uses Brevo through the Lovable connector gateway when configured.
import { buildCorsHeaders, handlePreflight } from "../_shared/cors.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { checkRateLimits } from "../_shared/rateLimit.ts";
import { handleWelcome } from "./handler.ts";

const APP_URL = Deno.env.get("APP_URL") ?? "https://najmah.app";
const FROM_EMAIL = Deno.env.get("WELCOME_FROM_EMAIL") ?? "no-reply@najmah.app";
const FROM_NAME = "NajmaH";
const SUPPORT_EMAIL = "support@najmah.com";

function admin() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
}

async function sendViaBrevo(to: string, name: string, subject: string, html: string) {
  const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
  const BREVO_KEY = Deno.env.get("BREVO_API_KEY");
  if (!LOVABLE_API_KEY || !BREVO_KEY) return { ok: false, reason: "brevo_not_configured" };
  const res = await fetch("https://connector-gateway.lovable.dev/brevo/smtp/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${LOVABLE_API_KEY}`,
      "X-Connection-Api-Key": BREVO_KEY,
    },
    body: JSON.stringify({
      sender: { name: FROM_NAME, email: FROM_EMAIL },
      to: [{ email: to, name: name || undefined }],
      subject,
      htmlContent: html,
      replyTo: { email: SUPPORT_EMAIL, name: "NajmaH Support" },
    }),
  });
  await res.text().catch(() => "");
  return res.ok ? { ok: true } : { ok: false, reason: `brevo_${res.status}` };
}

Deno.serve(async (req) => {
  const corsHeaders = buildCorsHeaders(req);
  const pre = handlePreflight(req);
  if (pre) return pre;

  return await handleWelcome(req, {
    corsHeaders,
    anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    appUrl: APP_URL,
    supportEmail: SUPPORT_EMAIL,
    getUser: async (token) => {
      const { data, error } = await admin().auth.getUser(token);
      const u = data?.user;
      if (error || !u) return null;
      const meta = (u.user_metadata ?? {}) as Record<string, unknown>;
      return {
        id: u.id,
        email: u.email ?? null,
        emailConfirmed: Boolean(u.email_confirmed_at),
        displayName: typeof meta.display_name === "string" ? meta.display_name : "",
      };
    },
    checkLimit: (userId) =>
      checkRateLimits(`u:${userId}`, "send-welcome-email", [
        { windowSec: 600, max: 3 },
        { windowSec: 86400, max: 5 },
      ]),
    alreadySent: async (user) => {
      const { data, error } = await admin()
        .from("email_delivery_log")
        .select("id")
        .eq("template", "welcome")
        .eq("recipient", user.email!)
        .eq("status", "sent")
        .limit(1);
      if (error) throw new Error(error.message);
      return (data ?? []).length > 0;
    },
    send: sendViaBrevo,
    log: async ({ user, status, error, language }) => {
      await admin().from("email_delivery_log").insert({
        template: "welcome",
        recipient: user.email,
        status,
        error,
        payload: { user_id: user.id, language },
      });
    },
  });
});
