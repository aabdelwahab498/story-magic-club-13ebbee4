import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "./rateLimit.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function req(headers: Record<string, string>) {
  return new Request("https://fn.test/x", { headers });
}

Deno.test("client IP ignores the spoofable leftmost X-Forwarded-For hop", () => {
  const ip = clientIpFromRequest(req({ "x-forwarded-for": "1.2.3.4, 198.51.100.7" }));
  assert(ip === "198.51.100.7", `expected rightmost hop, got ${ip}`);
});

Deno.test("cf-connecting-ip wins when it is a single valid address", () => {
  const ip = clientIpFromRequest(
    req({ "cf-connecting-ip": "203.0.113.5", "x-forwarded-for": "9.9.9.9, 198.51.100.7" }),
  );
  assert(ip === "203.0.113.5", `expected cf ip, got ${ip}`);
  const listed = clientIpFromRequest(
    req({ "cf-connecting-ip": "1.1.1.1, 2.2.2.2", "x-forwarded-for": "198.51.100.7" }),
  );
  assert(listed === "198.51.100.7", `comma cf header should be ignored, got ${listed}`);
});

Deno.test("invalid header values fall back to unknown", () => {
  assert(clientIpFromRequest(req({})) === "unknown", "empty headers");
  assert(
    clientIpFromRequest(req({ "x-forwarded-for": "evil, not-an-ip" })) === "unknown",
    "garbage xff accepted",
  );
});

Deno.test("limiter fails closed when its tables cannot be read", async () => {
  const originalFetch = globalThis.fetch;
  Deno.env.set("SUPABASE_URL", "https://backend.test");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fixture-service-key");
  globalThis.fetch = () =>
    Promise.resolve(
      new Response(JSON.stringify({ message: "relation does not exist", code: "42P01" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );
  try {
    const r = await checkRateLimit("ip:203.0.113.5", "test-endpoint", { windowSec: 60, max: 5 });
    assert(!r.allowed && r.reason === "unavailable", `expected fail-closed, got ${JSON.stringify(r)}`);
    assert(rateLimitResponse(r, {}).status === 503, "unavailable should map to 503");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
