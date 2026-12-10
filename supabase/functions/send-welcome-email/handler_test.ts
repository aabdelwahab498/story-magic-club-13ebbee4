import { handleWelcome, safeFirstName, type WelcomeDeps, type WelcomeUser, welcomeTemplate } from "./handler.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const ANON = "anon.key.eyJhbGciOiJIUzI1NiJ9.publicpublicpublic";
const TOKEN = "user.jwt.eyJhbGciOiJIUzI1NiJ9.signedinsignedin";
const USER: WelcomeUser = { id: "u1", email: "parent@example.com", emailConfirmed: true, displayName: "Mona Ali" };

function makeDeps(overrides: Partial<WelcomeDeps> = {}, user: WelcomeUser | null = USER) {
  const sent: Array<{ to: string; html: string }> = [];
  const logged: unknown[] = [];
  const deps: WelcomeDeps = {
    corsHeaders: {},
    anonKey: ANON,
    appUrl: "https://najmah.app",
    supportEmail: "support@najmah.com",
    getUser: (t) => Promise.resolve(t === TOKEN ? user : null),
    checkLimit: () => Promise.resolve({ allowed: true, retryAfter: 0 }),
    alreadySent: () => Promise.resolve(false),
    send: (to, _name, _subject, html) => {
      sent.push({ to, html });
      return Promise.resolve({ ok: true });
    },
    log: (row) => {
      logged.push(row);
      return Promise.resolve();
    },
    ...overrides,
  };
  return { deps, sent, logged };
}

function req(auth: string | undefined, body: unknown = { language: "ar" }) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (auth) headers.Authorization = auth;
  return new Request("https://x/functions/v1/send-welcome-email", { method: "POST", headers, body: JSON.stringify(body) });
}

Deno.test("welcome: anonymous and anon-key callers cannot send", async () => {
  const { deps, sent } = makeDeps();
  assert((await handleWelcome(req(undefined, { email: "victim@example.com" }), deps)).status === 401, "no token");
  assert((await handleWelcome(req(`Bearer ${ANON}`, { email: "victim@example.com" }), deps)).status === 401, "anon key");
  assert((await handleWelcome(req("Bearer some.invalid.token.value.xyz"), deps)).status === 401, "bad token");
  assert(sent.length === 0, "nothing sent");
});

Deno.test("welcome: goes only to the caller's own address, body email is ignored", async () => {
  const { deps, sent, logged } = makeDeps();
  const res = await handleWelcome(req(`Bearer ${TOKEN}`, { email: "victim@example.com", name: "<b>x</b>" }), deps);
  assert(res.status === 200, `expected 200, got ${res.status}`);
  assert(sent.length === 1 && sent[0].to === "parent@example.com", "sent to own address");
  assert(!sent[0].html.includes("victim@example.com"), "body email never used");
  assert(logged.length === 1, "delivery logged");
});

Deno.test("welcome: unconfirmed addresses are refused", async () => {
  const { deps, sent } = makeDeps({}, { ...USER, emailConfirmed: false });
  assert((await handleWelcome(req(`Bearer ${TOKEN}`), deps)).status === 403, "unconfirmed -> 403");
  assert(sent.length === 0, "nothing sent");
});

Deno.test("welcome: at most once per user", async () => {
  const { deps, sent } = makeDeps({ alreadySent: () => Promise.resolve(true) });
  const res = await handleWelcome(req(`Bearer ${TOKEN}`), deps);
  assert(res.status === 200 && (await res.json()).status === "already_sent", "already sent");
  assert(sent.length === 0, "not sent twice");
});

Deno.test("welcome: limiter and lookup failures fail closed", async () => {
  const { deps: limited, sent } = makeDeps({
    checkLimit: () => Promise.resolve({ allowed: false, retryAfter: 60, reason: "rate_limited" }),
  });
  assert((await handleWelcome(req(`Bearer ${TOKEN}`), limited)).status === 429, "429");
  const { deps: down } = makeDeps({
    checkLimit: () => Promise.resolve({ allowed: false, retryAfter: 30, reason: "unavailable" }),
  });
  assert((await handleWelcome(req(`Bearer ${TOKEN}`), down)).status === 503, "limiter down -> 503");
  const { deps: lookup } = makeDeps({ alreadySent: () => Promise.reject(new Error("db")) });
  assert((await handleWelcome(req(`Bearer ${TOKEN}`), lookup)).status === 503, "lookup down -> 503");
  assert(sent.length === 0, "nothing sent");
});

Deno.test("welcome: display name is escaped in the HTML", async () => {
  const evil = '<img src=x onerror="alert(1)">';
  const { deps, sent } = makeDeps({}, { ...USER, displayName: evil });
  await handleWelcome(req(`Bearer ${TOKEN}`, { language: "en" }), deps);
  assert(sent.length === 1, "sent");
  assert(!sent[0].html.includes("<img"), "no raw tag in HTML");
  const { html } = welcomeTemplate('"><script>x</script>', "en", "https://najmah.app", "support@najmah.com");
  assert(!html.includes("<script>") && html.includes("&lt;script&gt;"), "template escapes");
  assert(safeFirstName("  Mona Ali ") === "Mona" && safeFirstName(42) === "", "first name");
});
