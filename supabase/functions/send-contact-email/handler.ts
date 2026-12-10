// send-contact-email handler (dependency-injected for tests).
//
// The contact form is public by design, but it is the ONLY path that stores a
// contact message: direct inserts into public.contact_messages are revoked for
// anon/authenticated (migration 20261211000000). Each request is validated,
// rate limited per caller and globally (fail closed), moderated, stored with
// the service role, then forwarded to the fixed support inbox.

export interface ContactInput {
  name: string;
  email: string;
  subject: string;
  message: string;
  language: string;
}

export interface LimitResult {
  allowed: boolean;
  retryAfter: number;
  reason?: string;
}

export interface ContactDeps {
  corsHeaders: Record<string, string>;
  /** "u:<userId>" for a verified user, otherwise "ip:<addr>". */
  identify: (req: Request) => Promise<string>;
  checkCallerLimit: (identifier: string) => Promise<LimitResult>;
  checkGlobalLimit: () => Promise<LimitResult>;
  /** Returns null when allowed, or a ready Response when rejected. Throws on gateway failure. */
  moderate: (text: string, language: string) => Promise<Response | null>;
  isModerationGatewayError: (e: unknown) => e is { status: number };
  storeMessage: (row: ContactInput & { user_id: string | null }) => Promise<{ ok: boolean }>;
  forwardToSupport: (input: ContactInput) => Promise<{ ok: boolean; reason?: string }>;
  logDelivery: (entry: { status: string; error: string | null; input: ContactInput }) => Promise<void>;
}

const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']+\.[^\s@<>"']{2,}$/;
const MAX_BODY_BYTES = 8_192;

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max + 1) : "";
}

/** Returns the cleaned input, or null when any field is missing/invalid. */
export function validateContact(raw: unknown): ContactInput | null {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const name = str(b.name, 100);
  const email = str(b.email, 255);
  const subject = str(b.subject, 150);
  const message = str(b.message, 2000);
  const language = str(b.language, 5) || "en";
  if (!name || name.length > 100) return null;
  if (!email || email.length > 255 || !EMAIL_RE.test(email)) return null;
  if (subject.length > 150) return null;
  if (!message || message.length > 2000) return null;
  if (!/^[a-z]{2}(-[a-z]{2})?$/i.test(language)) return null;
  return { name, email, subject, message, language };
}

function json(body: unknown, status: number, cors: Record<string, string>, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", ...extra },
  });
}

function limited(r: LimitResult, cors: Record<string, string>) {
  if (r.reason === "unavailable") return json({ error: "rate_limit_unavailable" }, 503, cors);
  return json(
    { error: "rate_limited", retry_after: r.retryAfter },
    429,
    cors,
    { "Retry-After": String(r.retryAfter) },
  );
}

export async function handleContact(req: Request, deps: ContactDeps): Promise<Response> {
  const cors = deps.corsHeaders;
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, cors);

  const declared = Number(req.headers.get("content-length") || "0");
  if (declared > MAX_BODY_BYTES) return json({ error: "payload_too_large" }, 413, cors);

  const text = await req.text().catch(() => "");
  if (text.length > MAX_BODY_BYTES) return json({ error: "payload_too_large" }, 413, cors);
  let raw: unknown = null;
  try { raw = JSON.parse(text); } catch { raw = null; }
  const input = validateContact(raw);
  if (!input) return json({ error: "invalid_contact_message" }, 400, cors);

  let identifier: string;
  try {
    identifier = await deps.identify(req);
    const caller = await deps.checkCallerLimit(identifier);
    if (!caller.allowed) return limited(caller, cors);
    const global = await deps.checkGlobalLimit();
    if (!global.allowed) return limited(global, cors);
  } catch {
    return json({ error: "rate_limit_unavailable" }, 503, cors);
  }

  try {
    const rejected = await deps.moderate(
      [input.name, input.subject, input.message].join("\n").slice(0, 4000),
      input.language,
    );
    if (rejected) return rejected;
  } catch (e) {
    if (deps.isModerationGatewayError(e)) {
      return json({ error: "moderation_unavailable" }, e.status, cors);
    }
    return json({ error: "moderation_unavailable" }, 503, cors);
  }

  const userId = identifier.startsWith("u:") ? identifier.slice(2) : null;
  const stored = await deps.storeMessage({ ...input, user_id: userId }).catch(() => ({ ok: false }));
  if (!stored.ok) return json({ error: "store_failed" }, 500, cors);

  let status: "sent" | "failed" | "skipped" = "skipped";
  let error: string | null = null;
  try {
    const r = await deps.forwardToSupport(input);
    if (r.ok) status = "sent";
    else { status = "failed"; error = r.reason ?? "unknown"; }
  } catch (e) {
    status = "failed";
    error = (e as Error).message;
  }
  await deps.logDelivery({ status, error, input }).catch(() => undefined);

  // The message is safely stored; email forwarding is best-effort.
  return json({ ok: true, status }, 200, cors);
}
