// Stores a contact-form submission and forwards it to support@najmah.com via
// Brevo (if the BREVO_API_KEY connector is linked). See ./handler.ts.
import { buildCorsHeaders, handlePreflight } from "../_shared/cors.ts";
import {
  checkGlobalBudget,
  checkRateLimits,
  envLimit,
  identifierFromRequest,
} from "../_shared/rateLimit.ts";
import { moderateText, moderationRejectedResponse, ModerationGatewayError } from "../_shared/moderation.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleContact, type ContactInput } from "./handler.ts";

const SUPPORT_EMAIL = "support@najmah.com";
const FROM_EMAIL = Deno.env.get("CONTACT_FROM_EMAIL") ?? "no-reply@najmah.app";
const FROM_NAME = "NajmaH Contact Form";

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!),
  );
}

function admin() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
}

async function forwardToSupport(body: ContactInput): Promise<{ ok: boolean; reason?: string }> {
  const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
  const BREVO_KEY = Deno.env.get("BREVO_API_KEY");
  if (!LOVABLE_API_KEY || !BREVO_KEY) return { ok: false, reason: "brevo_not_configured" };

  const subject = `[NajmaH Contact] ${body.subject.slice(0, 120) || "(no subject)"}`;
  const html = `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;max-width:560px;">
  <h2 style="margin:0 0 12px;">New contact form message</h2>
  <table cellspacing="0" cellpadding="6" border="0" style="font-size:14px;">
    <tr><td><b>Name</b></td><td>${escapeHtml(body.name)}</td></tr>
    <tr><td><b>Email</b></td><td><a href="mailto:${escapeHtml(body.email)}">${escapeHtml(body.email)}</a></td></tr>
    <tr><td><b>Subject</b></td><td>${escapeHtml(body.subject)}</td></tr>
    <tr><td><b>Language</b></td><td>${escapeHtml(body.language)}</td></tr>
  </table>
  <h3 style="margin:18px 0 6px;">Message</h3>
  <pre style="white-space:pre-wrap;background:#f8fafc;border-radius:8px;padding:12px;font-family:inherit;font-size:14px;">${escapeHtml(body.message)}</pre>
</div>`;

  const res = await fetch("https://connector-gateway.lovable.dev/brevo/smtp/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${LOVABLE_API_KEY}`,
      "X-Connection-Api-Key": BREVO_KEY,
    },
    body: JSON.stringify({
      sender: { name: FROM_NAME, email: FROM_EMAIL },
      to: [{ email: SUPPORT_EMAIL, name: "NajmaH Support" }],
      replyTo: { email: body.email, name: body.name || undefined },
      subject,
      htmlContent: html,
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    return { ok: false, reason: `brevo_${res.status}_${txt.slice(0, 200)}` };
  }
  await res.text();
  return { ok: true };
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  const pre = handlePreflight(req);
  if (pre) return pre;

  return await handleContact(req, {
    corsHeaders,
    identify: identifierFromRequest,
    checkCallerLimit: (identifier) =>
      checkRateLimits(identifier, "send-contact-email", [
        { windowSec: 600, max: 2 },
        { windowSec: 3600, max: 5 },
        { windowSec: 86400, max: 10 },
      ]),
    checkGlobalLimit: () =>
      checkGlobalBudget("send-contact-email", envLimit("CONTACT_DAILY_GLOBAL_LIMIT", 300)),
    moderate: async (text, language) => {
      const verdict = await moderateText(text, { language });
      if (!verdict.allowed || verdict.severity === "high" || verdict.severity === "critical") {
        return moderationRejectedResponse(verdict, corsHeaders);
      }
      return null;
    },
    isModerationGatewayError: (e): e is ModerationGatewayError => e instanceof ModerationGatewayError,
    storeMessage: async (row) => {
      const { error } = await admin().from("contact_messages").insert({
        name: row.name,
        email: row.email,
        subject: row.subject || null,
        message: row.message,
        language: row.language,
        user_id: row.user_id,
      });
      if (error) console.error("[send-contact-email] store failed", error.message);
      return { ok: !error };
    },
    forwardToSupport,
    logDelivery: async ({ status, error, input }) => {
      await admin().from("email_delivery_log").insert({
        template: "contact_forward",
        recipient: SUPPORT_EMAIL,
        status,
        error,
        payload: {
          from_email: input.email,
          from_name: input.name,
          subject: input.subject,
          language: input.language,
        },
      });
    },
  });
});
