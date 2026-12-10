// ai-assistant handler (dependency-injected for tests).
//
// The assistant calls a paid model on every message, so it is available to
// signed-in users only: the public anon key is NOT a user session. Requests
// are rate limited per user and against a site-wide daily budget, and both
// the limiter and moderation fail closed.
import { AccessDenied, conversationMessages } from "../_shared/securityRules.ts";

export interface LimitResult {
  allowed: boolean;
  retryAfter: number;
  reason?: string;
}

export interface AssistantDeps {
  corsHeaders: Record<string, string>;
  anonKey: string;
  verifyUser: (token: string) => Promise<{ id: string } | null>;
  checkUserLimit: (userId: string) => Promise<LimitResult>;
  checkGlobalLimit: () => Promise<LimitResult>;
  /** Returns null when allowed, or a ready Response when rejected. Throws when unavailable. */
  moderate: (text: string, language: string) => Promise<Response | null>;
  /** Streams the model reply, or returns an error Response. */
  callModel: (
    messages: Array<{ role: string; content: string }>,
    language: string,
  ) => Promise<Response>;
}

const MAX_BODY_BYTES = 32_768;
const MAX_MESSAGES = 30;

function json(body: unknown, status: number, cors: Record<string, string>, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", ...extra },
  });
}

/** Extracts a strict `Bearer <token>`; anything else (including the anon key) is no session. */
export function sessionToken(req: Request, anonKey: string): string | null {
  const header = req.headers.get("Authorization") ?? "";
  const m = /^Bearer ([A-Za-z0-9._~+/=-]{20,4096})$/.exec(header);
  if (!m) return null;
  const token = m[1];
  if (anonKey && token === anonKey) return null;
  return token;
}

function limited(r: LimitResult, cors: Record<string, string>) {
  if (r.reason === "unavailable") return json({ error: "rate_limit_unavailable" }, 503, cors);
  return json({ error: "rate_limited", retry_after: r.retryAfter }, 429, cors, {
    "Retry-After": String(r.retryAfter),
  });
}

export async function handleAssistant(req: Request, deps: AssistantDeps): Promise<Response> {
  const cors = deps.corsHeaders;
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, cors);

  const token = sessionToken(req, deps.anonKey);
  if (!token) return json({ error: "auth_required" }, 401, cors);
  let user: { id: string } | null = null;
  try {
    user = await deps.verifyUser(token);
  } catch {
    user = null;
  }
  if (!user?.id) return json({ error: "auth_required" }, 401, cors);

  const declared = Number(req.headers.get("content-length") || "0");
  if (declared > MAX_BODY_BYTES) return json({ error: "payload_too_large" }, 413, cors);
  const text = await req.text().catch(() => "");
  if (text.length > MAX_BODY_BYTES) return json({ error: "payload_too_large" }, 413, cors);

  try {
    const perUser = await deps.checkUserLimit(user.id);
    if (!perUser.allowed) return limited(perUser, cors);
    const global = await deps.checkGlobalLimit();
    if (!global.allowed) return limited(global, cors);
  } catch {
    return json({ error: "rate_limit_unavailable" }, 503, cors);
  }

  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>;
  } catch { /* handled below */ }
  const language = typeof raw.language === "string" ? raw.language.slice(0, 5) : "";
  const messagesIn = Array.isArray(raw.messages) ? raw.messages : null;
  if (!messagesIn || messagesIn.length === 0 || messagesIn.length > MAX_MESSAGES) {
    return json({ error: "invalid_messages" }, 400, cors);
  }

  let messages: Array<{ role: string; content: string }>;
  try {
    messages = conversationMessages(messagesIn);
  } catch (e) {
    if (e instanceof AccessDenied) return json({ error: e.code }, e.status, cors);
    return json({ error: "invalid_messages" }, 400, cors);
  }
  if (messages.length === 0) return json({ error: "empty_messages" }, 400, cors);

  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  if (lastUser?.content) {
    try {
      const rejected = await deps.moderate(lastUser.content, language);
      if (rejected) return rejected;
    } catch {
      return json({ error: "moderation_unavailable" }, 503, cors);
    }
  }

  return await deps.callModel(messages, language);
}
