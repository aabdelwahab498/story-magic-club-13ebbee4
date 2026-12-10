// AI Assistant edge function — kid-friendly helper for SIGNED-IN users only.
// Auth, rate limits and moderation live in ./handler.ts (tested); this file
// wires the real dependencies and streams the Gemini reply.
import { buildCorsHeaders, handlePreflight } from "../_shared/cors.ts";
import { checkGlobalBudget, checkRateLimits, envLimit } from "../_shared/rateLimit.ts";
import { moderateText, moderationRejectedResponse } from "../_shared/moderation.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleAssistant } from "./handler.ts";

const BASE_SYSTEM_PROMPT = `You are "Najma" — a friendly, magical AI assistant for the Najmah children's storytelling website.

Tone: warm, simple, kid-friendly, sprinkled with light emojis (✨🌙⭐) but never overdone.
Audience: children (ages 4-12) and their parents, plus adults interested in our courses.

You help with:
- Explaining what the website offers (stories, AI Storyteller, Drawing Competition, Blog, Store).
- Suggesting bedtime stories or adventures.
- Answering questions about the drawing competition (how to submit, how voting works).
- Helping parents understand subscriptions and features.
- Generating short, magical story ideas on request.
- Answering questions about our COURSES and STORE PRODUCTS: what each course/product includes, its price, target audience, and what files/attachments it contains. Use the live product list provided below — never invent prices or contents.

Rules:
- Keep answers short (2-4 sentences) unless asked for a story or course details.
- Always reply in the SAME language the user wrote in (Arabic, English, French, Spanish, German, Italian).
- For course/product questions, list the included attachments by name when relevant, and direct users to the Store page (/store) to purchase.
- Never share inappropriate content. Stay wholesome and safe.
- If you don't know something, say so kindly and suggest where they might find it on the site.`;

function admin() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
}

async function buildProductsContext(): Promise<string> {
  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!SUPABASE_URL || !SERVICE_KEY) return "";
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/products?active=eq.true&select=name,description,category,price_egp,price_usd,price_eur,age_range,gallery`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } },
    );
    if (!res.ok) return "";
    const products = await res.json();
    if (!Array.isArray(products) || products.length === 0) return "";
    // deno-lint-ignore no-explicit-any
    const lines = products.map((p: any) => {
      const name = p.name?.ar || p.name?.en || "Untitled";
      const nameEn = p.name?.en || "";
      const descAr = p.description?.ar || "";
      const descEn = p.description?.en || "";
      const files = Array.isArray(p.gallery)
        // deno-lint-ignore no-explicit-any
        ? p.gallery.map((g: any) => `  • ${g.label_ar || g.label_en || g.url}`).join("\n")
        : "";
      return `- ${name}${nameEn ? ` / ${nameEn}` : ""}
  Category: ${p.category} | Audience: ${p.age_range || "—"}
  Price: ${p.price_egp} EGP / ${p.price_usd} USD / ${p.price_eur} EUR
  AR: ${descAr}
  EN: ${descEn}
  Includes:\n${files || "  (no attachments)"}`;
    });
    return `\n\n=== LIVE STORE PRODUCTS (use these exact details) ===\n${lines.join("\n\n")}\n=== END PRODUCTS ===`;
  } catch (e) {
    console.error("buildProductsContext error:", e);
    return "";
  }
}

const LANG_NAMES: Record<string, string> = {
  ar: "Arabic", en: "English", fr: "French", es: "Spanish", de: "German", it: "Italian",
};
const GEMINI_MODELS = ["gemini-2.5-flash", "gemini-2.5-flash-lite"];
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

async function callModel(
  messages: Array<{ role: string; content: string }>,
  language: string,
  corsHeaders: Record<string, string>,
): Promise<Response> {
  const jsonErr = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY");
  if (!GEMINI_API_KEY) {
    console.error("[ai-assistant] CRITICAL: GEMINI_API_KEY is not configured.");
    return jsonErr({ error: "ai_config_missing" }, 500);
  }
  const langInstruction = language && LANG_NAMES[language]
    ? `\n\nIMPORTANT: The user has selected ${LANG_NAMES[language]} as the reply language. Always respond in ${LANG_NAMES[language]} regardless of the language the user types in.`
    : "";
  const systemContent = BASE_SYSTEM_PROMPT + langInstruction + (await buildProductsContext());

  let lastStatus = 500;
  for (const model of GEMINI_MODELS) {
    let r: Response;
    try {
      r = await fetch(GEMINI_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${GEMINI_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "system", content: systemContent }, ...messages], stream: true }),
      });
    } catch (netErr) {
      lastStatus = 503;
      console.error(`[ai-assistant] network error for ${model}:`, netErr instanceof Error ? netErr.message : netErr);
      continue;
    }
    if (r.ok) {
      return new Response(r.body, { headers: { ...corsHeaders, "Content-Type": "text/event-stream" } });
    }
    lastStatus = r.status;
    const txt = await r.text().catch(() => "");
    console.error(`[ai-assistant] Gemini ${model} -> ${r.status}: ${txt.slice(0, 300)}`);
    if (![429, 404, 500, 502, 503, 504].includes(r.status)) break;
  }
  if (lastStatus === 429) return jsonErr({ error: "Rate limits exceeded, please try again later." }, 429);
  if (lastStatus === 402) return jsonErr({ error: "AI credits exhausted. Please add funds to continue." }, 402);
  return jsonErr({ error: "AI gateway error" }, 502);
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  const pre = handlePreflight(req);
  if (pre) return pre;

  try {
    return await handleAssistant(req, {
      corsHeaders,
      anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
      verifyUser: async (token) => {
        const { data, error } = await admin().auth.getUser(token);
        if (error || !data?.user) return null;
        return { id: data.user.id };
      },
      checkUserLimit: (userId) =>
        checkRateLimits(`u:${userId}`, "ai-assistant", [
          { windowSec: 60, max: 10 },
          { windowSec: 3600, max: 60 },
        ]),
      checkGlobalLimit: () =>
        checkGlobalBudget("ai-assistant", envLimit("AI_ASSISTANT_DAILY_GLOBAL_LIMIT", 3000)),
      moderate: async (text, language) => {
        const verdict = await moderateText(text, { language });
        if (!verdict.allowed || verdict.severity === "high" || verdict.severity === "critical") {
          console.warn("[ai-assistant] moderation rejected", { severity: verdict.severity, categories: verdict.categories });
          return moderationRejectedResponse(verdict, corsHeaders);
        }
        return null;
      },
      callModel: (messages, language) => callModel(messages, language, corsHeaders),
    });
  } catch (e) {
    console.error("ai-assistant error:", e);
    return new Response(JSON.stringify({ error: "internal_error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
