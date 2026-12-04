Deno.test("production billing diagnostic never signs, forwards or reads billing records", async () => {
  const originalServe = Deno.serve;
  const originalFetch = globalThis.fetch;
  let handler: ((request: Request) => Response | Promise<Response>) | undefined;
  let networkCalls = 0;
  Object.defineProperty(Deno, "serve", { configurable: true, value: (value: (request: Request) => Response | Promise<Response>) => { handler = value; return {}; } });
  globalThis.fetch = async () => { networkCalls++; throw new Error("Billing diagnostic contacted another service"); };
  try {
    await import("./index.ts");
    if (!handler) throw new Error("Diagnostic handler was not registered");
    const response = await handler(new Request("https://app.test/diagnostic", {
      method: "POST", body: JSON.stringify({ user_id: "00000000-0000-4000-8000-000000000001", tier: "pro" }),
    }));
    if (response.status !== 410 || networkCalls !== 0) throw new Error("Production diagnostic remained active");
  } finally {
    Object.defineProperty(Deno, "serve", { configurable: true, value: originalServe });
    globalThis.fetch = originalFetch;
  }
});