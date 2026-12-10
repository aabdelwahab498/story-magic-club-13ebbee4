// Pure mapping from a stored BYOK row to provider definitions.
//
// Security (Lovable scan: "Pro subscribers can make illustrations contact
// arbitrary sites"): the stored `base_url` is NEVER used. Text calls always go
// to the provider's official endpoint below, the "custom" provider is not
// supported, and image keys carry no base URL (illustrate-story resolves image
// endpoints from its own allowlist).

export interface UserProvider {
  source: "user";
  name: string; // e.g. "user:openai:abc1"
  url: string;
  key: string;
  models: string[];
  extraHeaders?: Record<string, string>;
}

export interface UserImageKey {
  provider: "openai" | "google" | "stability" | "replicate";
  apiKey: string;
  model?: string;
}

export interface ProviderRow {
  provider: string;
  base_url?: string | null;
  text_model: string | null;
  image_model: string | null;
  capabilities: string[] | null;
  label: string | null;
}

export const TEXT_DEFAULTS: Record<string, { url: string; model: string; headers?: Record<string, string> }> = {
  openai: { url: "https://api.openai.com/v1/chat/completions", model: "gpt-4o-mini" },
  openrouter: {
    url: "https://openrouter.ai/api/v1/chat/completions",
    model: "openai/gpt-4o-mini",
    headers: { "HTTP-Referer": "https://lovable.dev", "X-Title": "Starry Tales" },
  },
  google: {
    // Google's OpenAI-compatible endpoint
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    model: "gemini-2.5-flash",
  },
  anthropic: {
    url: "https://api.anthropic.com/v1/chat/completions",
    model: "claude-3-5-sonnet-latest",
  },
};

const IMAGE_PROVIDERS = new Set(["openai", "google", "stability", "replicate"]);

/** Model ids are plain identifiers; anything URL-like is ignored. */
function safeModel(v: string | null | undefined): string | undefined {
  if (!v) return undefined;
  const m = v.trim();
  return /^[A-Za-z0-9._:/@-]{1,120}$/.test(m) && !m.includes("://") ? m : undefined;
}

export function providersFromRow(
  row: ProviderRow,
  apiKey: string,
): { text?: UserProvider; image?: UserImageKey } {
  const caps = row.capabilities ?? ["text", "image"];
  const label = row.label ? row.label.replace(/[^a-z0-9_-]/gi, "").slice(0, 12) : "";
  const out: { text?: UserProvider; image?: UserImageKey } = {};

  const def = TEXT_DEFAULTS[row.provider];
  if (caps.includes("text") && def) {
    out.text = {
      source: "user",
      name: `user:${row.provider}${label ? `:${label}` : ""}`,
      url: def.url, // never row.base_url
      key: apiKey,
      models: [safeModel(row.text_model) ?? def.model],
      extraHeaders: def.headers,
    };
  }

  if (caps.includes("image") && IMAGE_PROVIDERS.has(row.provider)) {
    out.image = {
      provider: row.provider as UserImageKey["provider"],
      apiKey,
      model: safeModel(row.image_model),
    };
  }
  return out;
}
