type Handler = (request: Request) => Response | Promise<Response>;

Deno.test("PDF authorization cannot be bypassed by supplying page content", async (test) => {
  const originalServe = Deno.serve;
  const originalFetch = globalThis.fetch;
  const originalGet = Deno.env.get;
  let handler: Handler | undefined;
  let paid = false;
  let writes = 0;
  Object.defineProperty(Deno, "serve", { configurable: true, value: (value: Handler) => { handler = value; return {}; } });
  Deno.env.get = (key: string) => key === "SUPABASE_URL" ? "https://backend.test" :
    ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ANON_KEY"].includes(key) ? "fixture-credential" : undefined;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = input instanceof Request ? input.method : init?.method ?? "GET";
    let data: unknown;
    if (url.pathname === "/auth/v1/user") data = { id: "00000000-0000-4000-8000-000000000001" };
    else if (url.pathname.endsWith("/rpc/has_role")) data = false;
    else if (url.pathname.endsWith("/rpc/has_paid_feature")) data = paid;
    else if (url.pathname.endsWith("/rate_limit_blocks")) data = [];
    else if (url.pathname.endsWith("/rate_limit_events")) data = [];
    else if (url.pathname.endsWith("/ai_story_history") && method === "GET") {
      data = [{ id: "00000000-0000-4000-8000-000000000003", user_id: "00000000-0000-4000-8000-000000000002", pages: [] }];
    } else { writes++; throw new Error("Unexpected export or media operation"); }
    if (method === "HEAD") return new Response(null, { headers: { "Content-Range": "*/0" } });
    return new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
  };
  try {
    await import("./index.ts");
    if (!handler) throw new Error("PDF handler was not registered");
    const handle = handler;
    await test.step("missing session returns 401", async () => {
      const response = await handle(new Request("https://app.test/export", { method: "POST", body: "{}" }));
      if (response.status !== 401) throw new Error("Anonymous export was allowed");
    });
    await test.step("unpaid client-supplied pages return 403 without creating an export", async () => {
      const response = await handle(new Request("https://app.test/export", {
        method: "POST", headers: { Authorization: "Bearer fixture-user-token" },
        body: JSON.stringify({ pages: [{ text: "A story" }] }),
      }));
      if (response.status !== 403 || writes !== 0) throw new Error("Paid gate was bypassed");
    });
    await test.step("foreign story plus supplied pages returns 403 without saved-story mutation", async () => {
      paid = true;
      const response = await handle(new Request("https://app.test/export", {
        method: "POST", headers: { Authorization: "Bearer fixture-user-token" },
        body: JSON.stringify({ storyId: "00000000-0000-4000-8000-000000000003", pages: [{ text: "A story" }] }),
      }));
      if (response.status !== 403 || writes !== 0) throw new Error("Story ownership was bypassed");
    });
  } finally {
    Object.defineProperty(Deno, "serve", { configurable: true, value: originalServe });
    Deno.env.get = originalGet;
    globalThis.fetch = originalFetch;
  }
});