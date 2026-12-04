import { requireCaller } from "./securityAuth.ts";
import { AccessDenied } from "./securityRules.ts";

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}
async function rejected(action: () => Promise<unknown>, status: number): Promise<void> {
  try { await action(); } catch (error) {
    assert(error instanceof AccessDenied && error.status === status, "Unexpected rejection");
    return;
  }
  throw new Error("Unauthorized request was accepted");
}
const request = (token?: string) => new Request("https://app.test/action", {
  headers: token ? { Authorization: `Bearer ${token}` } : {},
});

Deno.test("missing credentials are rejected before any database access", async () => {
  await rejected(() => requireCaller(request()), 401);
});
Deno.test("empty credentials are rejected", async () => {
  await rejected(() => requireCaller(request(" ")), 401);
});
Deno.test("service authorization requires the actual configured credential", async () => {
  const originalGet = Deno.env.get;
  const originalFetch = globalThis.fetch;
  let requests = 0;
  Deno.env.get = (key: string) => key === "SUPABASE_URL" ? "https://backend.test" :
    key === "SUPABASE_SERVICE_ROLE_KEY" ? "fixture-service-credential" : undefined;
  globalThis.fetch = async () => { requests++; return new Response("{}", { status: 401 }); };
  try {
    await rejected(() => requireCaller(request("forged-service-role"), { allowService: true }), 401);
    assert(requests > 0, "Forged token was not verified");
    const before = requests;
    const caller = await requireCaller(request("fixture-service-credential"), { allowService: true, adminOnly: true });
    assert(caller.isService && caller.userId === null && requests === before, "Scheduled authorization changed");
  } finally { Deno.env.get = originalGet; globalThis.fetch = originalFetch; }
});
Deno.test("ordinary verified users cannot run administrator maintenance", async () => {
  const originalGet = Deno.env.get;
  const originalFetch = globalThis.fetch;
  Deno.env.get = (key: string) => key === "SUPABASE_URL" ? "https://backend.test" :
    key === "SUPABASE_SERVICE_ROLE_KEY" ? "fixture-service-credential" : undefined;
  globalThis.fetch = async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    const data = url.includes("/auth/v1/user") ? { id: "user-a", email: "user-a@example.test" } : [];
    return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
  };
  try { await rejected(() => requireCaller(request("fixture-user-token"), { adminOnly: true }), 403); }
  finally { Deno.env.get = originalGet; globalThis.fetch = originalFetch; }
});