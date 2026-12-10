// send-welcome-email handler (dependency-injected for tests).
//
// Security (Lovable scan: "welcome emails to any address"): the recipient is
// never taken from the request. The caller must hold a real user session;
// the email goes only to that user's own CONFIRMED address, at most once per
// user, and every user-controlled value in the HTML is escaped.

export interface WelcomeUser {
  id: string;
  email: string | null;
  emailConfirmed: boolean;
  displayName: string;
}

export interface WelcomeDeps {
  corsHeaders: Record<string, string>;
  anonKey: string;
  appUrl: string;
  supportEmail: string;
  getUser: (token: string) => Promise<WelcomeUser | null>;
  checkLimit: (userId: string) => Promise<{ allowed: boolean; retryAfter: number; reason?: string }>;
  /** True when a welcome email was already sent to this user. Throws on lookup failure. */
  alreadySent: (user: WelcomeUser) => Promise<boolean>;
  send: (to: string, name: string, subject: string, html: string) => Promise<{ ok: boolean; reason?: string }>;
  log: (row: { user: WelcomeUser; status: "sent" | "failed" | "skipped"; error: string | null; language: string }) => Promise<void>;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!),
  );
}

/** First word of the display name, plain text only, max 40 chars. */
export function safeFirstName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().split(/\s+/)[0]?.replace(/[\u0000-\u001f\u007f<>]/g, "").slice(0, 40) ?? "";
}

export function welcomeTemplate(name: string, lang: string, appUrl: string, supportEmail: string) {
  const isAr = lang.startsWith("ar");
  const safeName = escapeHtml(name);
  const greeting = isAr ? `أهلاً ${safeName || "صديقنا"} 👋` : `Hi ${safeName || "there"} 👋`;
  const subject = isAr ? "أهلاً بك في NajmaH" : "Welcome to NajmaH";
  const intro = isAr
    ? "يسعدنا انضمامك إلى عائلة نجمة! منصتنا تساعد الأطفال على عيش قصص تفاعلية ممتعة وتعليمية يصنعها الذكاء الاصطناعي."
    : "We're delighted to welcome you to NajmaH — an interactive AI-powered storytelling platform that helps children enjoy magical, educational stories tailored just for them.";
  const cta = isAr ? "افتح حسابي" : "Open my account";
  const support = escapeHtml(supportEmail);
  const supportLine = isAr
    ? `أي سؤال؟ راسلنا في أي وقت على <a href="mailto:${support}">${support}</a>`
    : `Questions? Reach us anytime at <a href="mailto:${support}">${support}</a>`;
  const app = escapeHtml(appUrl);

  const html = `<!doctype html>
<html lang="${isAr ? "ar" : "en"}" dir="${isAr ? "rtl" : "ltr"}">
<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${subject}</title></head>
<body style="margin:0;padding:0;background:#f6f5ff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f6f5ff;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background:#ffffff;border-radius:24px;overflow:hidden;box-shadow:0 8px 30px rgba(99,102,241,0.12);">
        <tr><td style="background:linear-gradient(135deg,#6366f1,#a855f7);padding:32px 28px;text-align:center;color:#ffffff;">
          <div style="font-size:36px;line-height:1;">✨</div>
          <h1 style="margin:8px 0 4px;font-size:24px;font-weight:800;">NajmaH</h1>
          <p style="margin:0;font-size:14px;opacity:0.9;">${isAr ? "قصص تفاعلية للأطفال" : "Interactive stories for kids"}</p>
        </td></tr>
        <tr><td style="padding:28px;">
          <h2 style="margin:0 0 12px;font-size:20px;">${greeting}</h2>
          <p style="margin:0 0 16px;font-size:15px;line-height:1.6;">${intro}</p>
          <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px auto;">
            <tr><td style="border-radius:999px;background:#6366f1;">
              <a href="${app}/auth" style="display:inline-block;padding:14px 28px;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;border-radius:999px;">${cta}</a>
            </td></tr>
          </table>
          <p style="margin:24px 0 0;font-size:13px;color:#64748b;line-height:1.6;text-align:center;">${supportLine}</p>
        </td></tr>
        <tr><td style="background:#f8fafc;padding:16px 28px;text-align:center;font-size:11px;color:#94a3b8;">
          © ${new Date().getFullYear()} NajmaH · <a href="${app}" style="color:#94a3b8;">${app.replace(/^https?:\/\//, "")}</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
  return { subject, html };
}

function json(body: unknown, status: number, cors: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

export async function handleWelcome(req: Request, deps: WelcomeDeps): Promise<Response> {
  const cors = deps.corsHeaders;
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, cors);

  const header = req.headers.get("Authorization") ?? "";
  const m = /^Bearer ([A-Za-z0-9._~+/=-]{20,4096})$/.exec(header);
  const token = m && m[1] !== deps.anonKey ? m[1] : null;
  if (!token) return json({ error: "auth_required" }, 401, cors);

  let user: WelcomeUser | null = null;
  try {
    user = await deps.getUser(token);
  } catch {
    user = null;
  }
  if (!user?.id) return json({ error: "auth_required" }, 401, cors);
  if (!user.email || !user.emailConfirmed) return json({ error: "email_not_confirmed" }, 403, cors);

  if (Number(req.headers.get("content-length") || "0") > 1024) {
    return json({ error: "payload_too_large" }, 413, cors);
  }
  // Only the language is read from the body; any email/name sent is ignored.
  const raw = await req.json().catch(() => ({})) as Record<string, unknown>;
  const lang = typeof raw?.language === "string" && /^[a-z]{2}(-[a-z]{2})?$/i.test(raw.language)
    ? raw.language.toLowerCase()
    : "en";

  try {
    const rl = await deps.checkLimit(user.id);
    if (!rl.allowed) {
      return rl.reason === "unavailable"
        ? json({ error: "rate_limit_unavailable" }, 503, cors)
        : json({ error: "rate_limited", retry_after: rl.retryAfter }, 429, cors);
    }
    if (await deps.alreadySent(user)) return json({ ok: true, status: "already_sent" }, 200, cors);
  } catch {
    return json({ error: "temporarily_unavailable" }, 503, cors);
  }

  const name = safeFirstName(user.displayName);
  const { subject, html } = welcomeTemplate(name, lang, deps.appUrl, deps.supportEmail);

  let status: "sent" | "failed" = "failed";
  let error: string | null = null;
  try {
    const r = await deps.send(user.email, name, subject, html);
    if (r.ok) status = "sent";
    else error = r.reason ?? "send_failed";
  } catch (e) {
    error = e instanceof Error ? e.message.slice(0, 200) : "send_failed";
  }
  try {
    await deps.log({ user, status, error, language: lang });
  } catch { /* best effort */ }

  return json({ ok: status === "sent", status }, 200, cors);
}
