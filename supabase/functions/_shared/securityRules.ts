/** Rules for callers whose credentials have already been verified server-side. */
export interface VerifiedCaller {
  userId: string | null;
  email: string | null;
  isAdmin: boolean;
  isService: boolean;
}

export class AccessDenied extends Error {
  constructor(public readonly status: number, public readonly code: string) {
    super(code);
  }
}

/** Ordinary users can retry only their own backup, never a global run. */
export function backupTarget(caller: VerifiedCaller, requested?: string): string | null {
  if (caller.isService || caller.isAdmin) return requested ?? null;
  if (!caller.userId) throw new AccessDenied(401, "unauthorized");
  if (requested && requested !== caller.userId) throw new AccessDenied(403, "forbidden");
  return caller.userId;
}

/** A bundle may only be signed from the verified owner's namespace. */
export function ownsBundlePath(userId: string, path: unknown): path is string {
  if (typeof path !== "string") return false;
  const segments = path.split("/");
  return segments.length === 2 && segments[0] === userId &&
    /^[A-Za-z0-9_-]+\.zip$/.test(segments[1]);
}

/** The client may supply conversation turns, never server instructions. */
export function conversationMessages(input: unknown): { role: "user" | "assistant"; content: string }[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > 30) {
    throw new AccessDenied(400, "invalid_messages");
  }
  const messages: { role: "user" | "assistant"; content: string }[] = [];
  for (const value of input) {
    if (!value || typeof value !== "object") throw new AccessDenied(400, "invalid_messages");
    const message = value as { role?: unknown; content?: unknown };
    if (message.role !== "user" && message.role !== "assistant") {
      throw new AccessDenied(400, "invalid_message_role");
    }
    if (typeof message.content !== "string") throw new AccessDenied(400, "invalid_messages");
    const content = message.content.slice(0, 4000);
    if (content.length > 0) messages.push({ role: message.role, content });
  }
  if (messages.length === 0) throw new AccessDenied(400, "empty_messages");
  return messages;
}