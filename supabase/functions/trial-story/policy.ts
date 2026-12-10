// Guest (anonymous) free-trial policy — pure and unit tested.
//
// The trial is intentionally open to guests, but paid AI is only spent when
// every guard passes. Otherwise the guest still gets a story, written by the
// local template engine at zero cost.

export const ALLOWED_LANGS = new Set(["en", "ar", "de", "fr", "it", "es"]);
/** Guests may add short details only; long prompts are a cost-abuse vector. */
export const GUEST_PROMPT_MAX = 600;
/** Older clients may still send long prompts; accept and truncate them. */
export const MAX_BODY_BYTES = 16_384;

export interface TrialInput {
  childName: string;
  theme: string;
  age: number;
  language: string;
  customPrompt: string;
  fingerprint: string;
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max).trim() : "");

/** Returns the clamped input, or null when required fields are missing/invalid. */
export function parseTrialInput(raw: unknown): TrialInput | null {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const childName = str(r.childName, 60);
  const theme = str(r.theme, 80);
  const age = Number(r.age);
  if (!childName || !theme || !Number.isFinite(age) || age < 3 || age > 12) return null;
  let language = str(r.language, 5).toLowerCase() || "ar";
  if (!ALLOWED_LANGS.has(language)) language = "en";
  return {
    childName,
    theme,
    age: Math.round(age),
    language,
    customPrompt: str(r.customPrompt, GUEST_PROMPT_MAX),
    fingerprint: str(r.fingerprint, 128),
  };
}

/** Everything the guest typed that reaches the model must be moderated. */
export function moderationText(input: TrialInput): string {
  return [input.childName, input.theme, input.customPrompt].filter(Boolean).join("\n");
}

export interface LimitLike {
  allowed: boolean;
  reason?: string;
}

export type Gate =
  | { kind: "reject"; status: 429 }
  | { kind: "local"; reason: "limiter_unavailable" | "budget_exhausted" | "moderation_unavailable" }
  | { kind: "ai" };

/**
 * Per-IP limit decides whether the guest is served at all; the limiter being
 * down is not the guest's fault, so it degrades to a free local story.
 */
export function gateForIpLimit(ipLimit: LimitLike): Gate | null {
  if (ipLimit.allowed) return null;
  if (ipLimit.reason === "unavailable") return { kind: "local", reason: "limiter_unavailable" };
  return { kind: "reject", status: 429 };
}

/**
 * Paid AI runs only when the site-wide daily AI budget has room and the
 * guest's text was actually moderated (moderation outage => local story).
 */
export function decideAi(opts: { budget: LimitLike; moderated: boolean }): Gate {
  if (!opts.moderated) return { kind: "local", reason: "moderation_unavailable" };
  if (!opts.budget.allowed) return { kind: "local", reason: "budget_exhausted" };
  return { kind: "ai" };
}
