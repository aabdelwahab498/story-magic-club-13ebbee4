import { type ContactDeps, handleContact, validateContact } from "./handler.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const VALID = {
  name: "Mona",
  email: "mona@example.com",
  subject: "Hello",
  message: "I love the stories",
  language: "ar",
};

function makeDeps(overrides: Partial<ContactDeps> = {}) {
  const stored: unknown[] = [];
  const forwarded: unknown[] = [];
  const deps: ContactDeps = {
    corsHeaders: {},
    identify: () => Promise.resolve("ip:203.0.113.9"),
    checkCallerLimit: () => Promise.resolve({ allowed: true, retryAfter: 0 }),
    checkGlobalLimit: () => Promise.resolve({ allowed: true, retryAfter: 0 }),
    moderate: () => Promise.resolve(null),
    isModerationGatewayError: (e): e is { status: number } =>
      typeof e === "object" && e !== null && "status" in e,
    storeMessage: (row) => {
      stored.push(row);
      return Promise.resolve({ ok: true });
    },
    forwardToSupport: (input) => {
      forwarded.push(input);
      return Promise.resolve({ ok: true });
    },
    logDelivery: () => Promise.resolve(),
    ...overrides,
  };
  return { deps, stored, forwarded };
}

function post(body: unknown) {
  return new Request("https://fn.test/send-contact-email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

Deno.test("validateContact rejects missing or oversized fields", () => {
  assert(validateContact(VALID) !== null, "valid input rejected");
  assert(validateContact({ ...VALID, name: "" }) === null, "empty name accepted");
  assert(validateContact({ ...VALID, email: "not-an-email" }) === null, "bad email accepted");
  assert(validateContact({ ...VALID, message: "x".repeat(2001) }) === null, "long message accepted");
  assert(validateContact({ ...VALID, language: "<script>" }) === null, "bad language accepted");
});

Deno.test("valid message is stored and forwarded", async () => {
  const { deps, stored, forwarded } = makeDeps();
  const res = await handleContact(post(VALID), deps);
  assert(res.status === 200, `expected 200, got ${res.status}`);
  assert(stored.length === 1 && forwarded.length === 1, "message not stored/forwarded");
});

Deno.test("signed-in caller id is attached; guests store null user_id", async () => {
  const user = makeDeps({ identify: () => Promise.resolve("u:user-123") });
  await handleContact(post(VALID), user.deps);
  assert((user.stored[0] as { user_id: string }).user_id === "user-123", "user id missing");

  const guest = makeDeps();
  await handleContact(post(VALID), guest.deps);
  assert((guest.stored[0] as { user_id: string | null }).user_id === null, "guest got user id");
});

Deno.test("invalid input returns 400 without storing", async () => {
  const { deps, stored } = makeDeps();
  const res = await handleContact(post({ ...VALID, email: "nope" }), deps);
  assert(res.status === 400 && stored.length === 0, "invalid input stored");
});

Deno.test("per-caller and global limits return 429 without storing", async () => {
  const caller = makeDeps({
    checkCallerLimit: () => Promise.resolve({ allowed: false, retryAfter: 600, reason: "rate_limited" }),
  });
  let res = await handleContact(post(VALID), caller.deps);
  assert(res.status === 429 && caller.stored.length === 0, "caller limit bypassed");

  const global = makeDeps({
    checkGlobalLimit: () => Promise.resolve({ allowed: false, retryAfter: 86400, reason: "rate_limited" }),
  });
  res = await handleContact(post(VALID), global.deps);
  assert(res.status === 429 && global.stored.length === 0, "global limit bypassed");
});

Deno.test("limiter failure fails closed (503)", async () => {
  const unavailable = makeDeps({
    checkCallerLimit: () => Promise.resolve({ allowed: false, retryAfter: 30, reason: "unavailable" }),
  });
  let res = await handleContact(post(VALID), unavailable.deps);
  assert(res.status === 503 && unavailable.stored.length === 0, "unavailable limiter let traffic in");

  const throwing = makeDeps({ checkCallerLimit: () => Promise.reject(new Error("db down")) });
  res = await handleContact(post(VALID), throwing.deps);
  assert(res.status === 503 && throwing.stored.length === 0, "throwing limiter let traffic in");
});

Deno.test("moderation rejection and gateway failure never store", async () => {
  const rejected = makeDeps({
    moderate: () => Promise.resolve(new Response("{}", { status: 422 })),
  });
  let res = await handleContact(post(VALID), rejected.deps);
  assert(res.status === 422 && rejected.stored.length === 0, "rejected content stored");

  const down = makeDeps({ moderate: () => Promise.reject({ status: 503 }) });
  res = await handleContact(post(VALID), down.deps);
  assert(res.status === 503 && down.stored.length === 0, "unmoderated content stored");
});

Deno.test("oversized body is refused before parsing", async () => {
  const { deps, stored } = makeDeps();
  const res = await handleContact(post({ ...VALID, message: "x".repeat(9000) }), deps);
  assert(res.status === 413 && stored.length === 0, "oversized body accepted");
});
