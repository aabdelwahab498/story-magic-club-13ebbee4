import { providersFromRow, TEXT_DEFAULTS } from "./userKeyProviders.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

const row = (over: Record<string, unknown> = {}) => ({
  provider: "openai",
  base_url: null as string | null,
  text_model: null as string | null,
  image_model: null as string | null,
  capabilities: ["text", "image"],
  label: null as string | null,
  ...over,
});

Deno.test("BYOK: a stored base_url never changes where text requests go", () => {
  for (const evil of ["http://169.254.169.254/latest/meta-data", "https://evil.example/v1", "http://localhost:5432"]) {
    const { text } = providersFromRow(row({ base_url: evil }), "sk-test");
    assert(text, "openai text provider built");
    assert(text.url === TEXT_DEFAULTS.openai.url, `url must be official, got ${text.url}`);
  }
});

Deno.test("BYOK: the custom provider is not supported for text or images", () => {
  const out = providersFromRow(
    row({ provider: "custom", base_url: "https://evil.example/v1/chat/completions", text_model: "x" }),
    "sk-test",
  );
  assert(!out.text && !out.image, "custom rows produce nothing");
});

Deno.test("BYOK: image keys carry no base URL", () => {
  const { image } = providersFromRow(
    row({ provider: "stability", base_url: "https://evil.example/img", capabilities: ["image"] }),
    "sk-test",
  );
  assert(image && image.provider === "stability", "stability image key built");
  assert(!("baseUrl" in image), "no baseUrl on image keys");
});

Deno.test("BYOK: URL-like model names are ignored, capabilities respected", () => {
  const { text } = providersFromRow(row({ text_model: "https://evil.example/model" }), "sk-test");
  assert(text?.models[0] === TEXT_DEFAULTS.openai.model, "URL-like model falls back to default");
  const textOnly = providersFromRow(row({ capabilities: ["text"] }), "sk-test");
  assert(textOnly.text && !textOnly.image, "text-only capability");
  const ok = providersFromRow(row({ provider: "openrouter", text_model: "anthropic/claude-3.5-sonnet" }), "k");
  assert(ok.text?.models[0] === "anthropic/claude-3.5-sonnet", "normal model ids kept");
  assert(ok.text?.url === TEXT_DEFAULTS.openrouter.url, "openrouter official url");
});
