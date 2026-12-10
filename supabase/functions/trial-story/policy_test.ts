import {
  decideAi,
  gateForIpLimit,
  GUEST_PROMPT_MAX,
  moderationText,
  parseTrialInput,
} from "./policy.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const BASE = { childName: "Laila", theme: "space", age: 6, language: "ar" };

Deno.test("trial policy: guest details are capped at 600 characters", () => {
  const input = parseTrialInput({ ...BASE, customPrompt: "x".repeat(8000) });
  assert(input, "valid input parses");
  assert(input.customPrompt.length === GUEST_PROMPT_MAX && GUEST_PROMPT_MAX === 600, "prompt truncated to 600");
});

Deno.test("trial policy: invalid input is rejected, language falls back to en", () => {
  assert(parseTrialInput({ ...BASE, childName: "" }) === null, "missing name");
  assert(parseTrialInput({ ...BASE, age: 2 }) === null, "age too low");
  assert(parseTrialInput({ ...BASE, age: 13 }) === null, "age too high");
  assert(parseTrialInput("not an object") === null, "non-object");
  assert(parseTrialInput({ ...BASE, language: "xx" })?.language === "en", "unknown language -> en");
});

Deno.test("trial policy: the custom prompt is moderated, not only name and theme", () => {
  const input = parseTrialInput({ ...BASE, customPrompt: "a dragon who learns to share" })!;
  const text = moderationText(input);
  assert(text.includes("Laila") && text.includes("space"), "name and theme included");
  assert(text.includes("a dragon who learns to share"), "custom prompt included");
});

Deno.test("trial policy: per-IP limit rejects abuse, limiter outage degrades to local", () => {
  assert(gateForIpLimit({ allowed: true }) === null, "allowed -> continue");
  assert(gateForIpLimit({ allowed: false, reason: "rate_limited" })?.kind === "reject", "rate limited -> 429");
  assert(gateForIpLimit({ allowed: false, reason: "blocked" })?.kind === "reject", "blocked -> 429");
  const outage = gateForIpLimit({ allowed: false, reason: "unavailable" });
  assert(outage?.kind === "local" && outage.reason === "limiter_unavailable", "outage -> free local story");
});

Deno.test("trial policy: paid AI only with room in the daily budget and moderated text", () => {
  assert(decideAi({ budget: { allowed: true }, moderated: true }).kind === "ai", "all guards pass -> AI");
  const spent = decideAi({ budget: { allowed: false, reason: "rate_limited" }, moderated: true });
  assert(spent.kind === "local" && spent.reason === "budget_exhausted", "budget exhausted -> local");
  const down = decideAi({ budget: { allowed: false, reason: "unavailable" }, moderated: true });
  assert(down.kind === "local", "budget limiter down -> local");
  const unmoderated = decideAi({ budget: { allowed: true }, moderated: false });
  assert(unmoderated.kind === "local" && unmoderated.reason === "moderation_unavailable", "unmoderated -> local");
});
