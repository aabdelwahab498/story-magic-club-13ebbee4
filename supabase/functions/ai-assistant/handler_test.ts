import { type AssistantDeps, handleAssistant, sessionToken } from "./handler.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const ANON = "anon.key.eyJhbGciOiJIUzI1NiJ9.publicpublicpublic";
const USER_TOKEN = "user.jwt.eyJhbGciOiJIUzI1NiJ9.signedinsignedin";
const BODY = JSON.stringify({ messages: [{ role: "user", content: "Tell me a bedtime story" }], language: "ar" });

function makeDeps(overrides: Partial<AssistantDeps> = {}) {
  const calls = { model: 0, userLimit: [] as string[], moderated: 0 };
  const deps: AssistantDeps = {
    corsHeaders: {},
    anonKey: ANON,
    verifyUser: (t) => Promise.resolve(t === USER_TOKEN ? { id: "user-1" } : null),
    checkUserLimit: (id) => {
      calls.userLimit.push(id);
      return Promise.resolve({ allowed: true, retryAfter: 0 });
    },
    checkGlobalLimit: () => Promise.resolve({ allowed: true, retryAfter: 0 }),
    moderate: () => {
      calls.moderated++;
      return Promise.resolve(null);
    },
    callModel: () => {
      calls.model++;
      return Promise.resolve(new Response("data: hi\n\n", { headers: { "Content-Type": "text/event-stream" } }));
    },
    ...overrides,
  };
  return { deps, calls };
}

function req(auth?: string, body = BODY) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (auth !== undefined) headers.Authorization = auth;
  return new Request("https://x/functions/v1/ai-assistant", { method: "POST", headers, body });
}

Deno.test("ai-assistant: no Authorization header is rejected without calling the model", async () => {
  const { deps, calls } = makeDeps();
  const res = await handleAssistant(req(), deps);
  assert(res.status === 401, `expected 401, got ${res.status}`);
  assert(calls.model === 0 && calls.userLimit.length === 0, "no work for anonymous callers");
});

Deno.test("ai-assistant: the public anon key is not a session", async () => {
  const verified: string[] = [];
  const { deps, calls } = makeDeps({
    verifyUser: (t) => {
      verified.push(t);
      return Promise.resolve({ id: "should-not-happen" });
    },
  });
  const res = await handleAssistant(req(`Bearer ${ANON}`), deps);
  assert(res.status === 401, `expected 401, got ${res.status}`);
  assert(verified.length === 0 && calls.model === 0, "anon key must never be verified or reach the model");
  assert(sessionToken(req(`Bearer ${ANON}`), ANON) === null, "sessionToken ignores the anon key");
});

Deno.test("ai-assistant: an invalid or failing token verification is rejected", async () => {
  const { deps, calls } = makeDeps();
  assert((await handleAssistant(req("Bearer not.a.real.user.token.at.all"), deps)).status === 401, "invalid token");
  const { deps: throwing } = makeDeps({ verifyUser: () => Promise.reject(new Error("auth down")) });
  assert((await handleAssistant(req(`Bearer ${USER_TOKEN}`), throwing)).status === 401, "verifier error");
  assert((await handleAssistant(req("Basic abc"), deps)).status === 401, "non-bearer scheme");
  assert(calls.model === 0, "model not called");
});

Deno.test("ai-assistant: a signed-in user gets the stream, limited per user id", async () => {
  const { deps, calls } = makeDeps();
  const res = await handleAssistant(req(`Bearer ${USER_TOKEN}`), deps);
  assert(res.status === 200, `expected 200, got ${res.status}`);
  assert(res.headers.get("Content-Type") === "text/event-stream", "streams SSE");
  assert(calls.userLimit[0] === "user-1", "rate limited by the verified user id");
  assert(calls.moderated === 1 && calls.model === 1, "moderated then called once");
});

Deno.test("ai-assistant: per-user and global limits return 429", async () => {
  const { deps: perUser, calls } = makeDeps({
    checkUserLimit: () => Promise.resolve({ allowed: false, retryAfter: 42, reason: "rate_limited" }),
  });
  const r1 = await handleAssistant(req(`Bearer ${USER_TOKEN}`), perUser);
  assert(r1.status === 429 && r1.headers.get("Retry-After") === "42", "per-user 429");
  const { deps: global } = makeDeps({
    checkGlobalLimit: () => Promise.resolve({ allowed: false, retryAfter: 600, reason: "rate_limited" }),
  });
  assert((await handleAssistant(req(`Bearer ${USER_TOKEN}`), global)).status === 429, "global 429");
  assert(calls.model === 0, "model not called");
});

Deno.test("ai-assistant: limiter failure fails closed with 503", async () => {
  const { deps: unavailable, calls } = makeDeps({
    checkUserLimit: () => Promise.resolve({ allowed: false, retryAfter: 30, reason: "unavailable" }),
  });
  assert((await handleAssistant(req(`Bearer ${USER_TOKEN}`), unavailable)).status === 503, "unavailable -> 503");
  const { deps: throwing } = makeDeps({ checkGlobalLimit: () => Promise.reject(new Error("db down")) });
  assert((await handleAssistant(req(`Bearer ${USER_TOKEN}`), throwing)).status === 503, "throw -> 503");
  assert(calls.model === 0, "model not called");
});

Deno.test("ai-assistant: moderation failure fails closed, rejection is returned as-is", async () => {
  const { deps: down, calls } = makeDeps({ moderate: () => Promise.reject(new Error("gateway down")) });
  assert((await handleAssistant(req(`Bearer ${USER_TOKEN}`), down)).status === 503, "moderation down -> 503");
  const { deps: rejecting } = makeDeps({
    moderate: () => Promise.resolve(new Response("{}", { status: 422 })),
  });
  assert((await handleAssistant(req(`Bearer ${USER_TOKEN}`), rejecting)).status === 422, "rejected -> 422");
  assert(calls.model === 0, "model not called");
});

Deno.test("ai-assistant: malformed and oversized bodies are rejected", async () => {
  const { deps, calls } = makeDeps();
  assert((await handleAssistant(req(`Bearer ${USER_TOKEN}`, "not json"), deps)).status === 400, "bad json");
  const tooMany = JSON.stringify({ messages: Array.from({ length: 31 }, () => ({ role: "user", content: "x" })) });
  assert((await handleAssistant(req(`Bearer ${USER_TOKEN}`, tooMany), deps)).status === 400, "too many messages");
  const huge = JSON.stringify({ messages: [{ role: "user", content: "x".repeat(40_000) }] });
  assert((await handleAssistant(req(`Bearer ${USER_TOKEN}`, huge), deps)).status === 413, "too large");
  const getReq = new Request("https://x", { method: "GET", headers: { Authorization: `Bearer ${USER_TOKEN}` } });
  assert((await handleAssistant(getReq, deps)).status === 405, "GET not allowed");
  assert(calls.model === 0, "model not called");
});
