// trial-story — Anonymous Free-Trial story preview (Production-safe).
//
// Guarantees:
//   • ALWAYS returns 200 with a usable story (uses local fallback if every
//     AI provider fails / is out of credits / times out).
//   • Never exposes provider errors to the client.
//   • Logs every attempt to `trial_usage` (provider, model, error_code,
//     latency_ms, fallback_used, stage).
//   • Strict guest limits (see ./policy.ts): per-IP 5/min and 30/day using
//     the non-spoofable client IP, guest details capped at 600 chars, every
//     typed field moderated, and a site-wide daily AI budget
//     (TRIAL_AI_DAILY_BUDGET, default 500). When the budget is spent, the
//     limiter is down or moderation is unavailable, the guest still gets a
//     free local story and no paid AI is called.
//
// The only non-200 responses are:
//   • 413 payload too large
//   • 429 rate-limit / abuse block
//   • 400 invalid input (childName/age/theme missing) or rejected content
// All AI/provider failures degrade to a local fallback and still return 200.

import { buildCorsHeaders, handlePreflight } from "../_shared/cors.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

import { planStory } from "../_shared/sel/planner.ts";
import { writeStory } from "../_shared/sel/writer.ts";
import { moderateText } from "../_shared/moderation.ts";
import {
  checkGlobalBudget,
  checkRateLimits,
  clientIpFromRequest,
  envLimit,
  rateLimitResponse,
} from "../_shared/rateLimit.ts";
import { localBlueprint, localStory } from "../_shared/sel/localFallback.ts";
import { decideAi, gateForIpLimit, MAX_BODY_BYTES, moderationText, parseTrialInput } from "./policy.ts";

const TRIAL_PAGES = 3;

function ageToBand(age: number): "3-5" | "6-8" | "9-12" {
  if (age <= 5) return "3-5";
  if (age <= 8) return "6-8";
  return "9-12";
}

function json(obj: unknown, status: number, corsHeaders: Record<string, string>) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// Classify a thrown error from gateway → short code for logs.
function classifyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const m = msg.match(/\b(402|429|401|403|404|500|502|503|504)\b/);
  if (m) return `http_${m[1]}`;
  if (/abort|timeout/i.test(msg)) return "timeout";
  if (/network|fetch/i.test(msg)) return "network";
  if (/json|parse/i.test(msg)) return "parse_error";
  return "unknown";
}

serve(async (req) => {
  try {
    return await handle(req);
  } catch (e) {
    console.error("[trial-story] CRITICAL unhandled, returning local story", e);
    const corsHeaders = buildCorsHeaders(req);
    // last-resort local story so the user never sees a crash
    const safe = localStory({ childName: "Hero", age: 6, ageBand: "6-8", theme: "adventure", language: "en" });
    return new Response(JSON.stringify({
      requestId: crypto.randomUUID(),
      teaser: true,
      title: safe.title,
      pages: safe.pages.slice(0, 3).map(p => ({
        index: p.index, text: p.text, emotionTag: p.emotionTag,
        illustrationPrompt: p.illustrationPrompt, imageUrl: null,
      })),
      totalPages: safe.pages.length,
      shownPages: Math.min(3, safe.pages.length),
      fallbackUsed: true,
    }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});

async function handle(req: Request): Promise<Response> {
  const corsHeaders = buildCorsHeaders(req);
  const pre = handlePreflight(req);
  if (pre) return pre;

  const requestId = crypto.randomUUID();
  const t0 = Date.now();
  const log = (msg: string, extra: Record<string, unknown> = {}) =>
    console.log(`[trial-story][${requestId}] ${msg}`, { ms: Date.now() - t0, ...extra });
  const fail = (msg: string, extra: Record<string, unknown> = {}) =>
    console.error(`[trial-story][${requestId}] ${msg}`, { ms: Date.now() - t0, ...extra });

  // Body guard (guest details are truncated to 600 chars after parsing)
  const cl = Number(req.headers.get("content-length") || "0");
  if (cl > MAX_BODY_BYTES) {
    return json({ error: "payload_too_large", message: "Request too large." }, 413, corsHeaders);
  }

  const ip = clientIpFromRequest(req);
  const ua = (req.headers.get("user-agent") ?? "").slice(0, 300);

  // Strict per-IP limit. A limiter outage degrades to a free local story.
  const rl = await checkRateLimits(`ip:${ip}`, "trial-story", [
    { windowSec: 60,    max: 5,  blockSec: 120  },
    { windowSec: 86400, max: 30, blockSec: 3600 },
  ]);
  const ipGate = gateForIpLimit(rl);
  if (ipGate?.kind === "reject") {
    fail("rate_limited", { ip, reason: rl.reason, retryAfter: rl.retryAfter });
    return rateLimitResponse(rl, corsHeaders);
  }
  let forceLocalReason: string | null = ipGate?.kind === "local" ? ipGate.reason : null;

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  // Unified logging helper: best-effort, never throws.
  const logEvent = async (row: {
    stage: string;
    childName?: string;
    theme?: string;
    provider?: string;
    model?: string;
    errorCode?: string | null;
    fallbackUsed?: boolean;
    pagesCount?: number;
    fingerprint?: string;
  }) => {
    try {
      await admin.from("trial_usage").insert([{
        fingerprint: row.fingerprint ?? `req:${requestId}`,
        ip,
        user_agent: ua,
        child_name: row.childName ?? null,
        theme: (row.theme ?? "").slice(0, 240),
        story_id: requestId,
        pages_count: row.pagesCount ?? 0,
        provider: row.provider ?? null,
        model: row.model ?? null,
        error_code: row.errorCode ?? null,
        latency_ms: Date.now() - t0,
        fallback_used: !!row.fallbackUsed,
        stage: row.stage,
      }]);
    } catch (e) {
      console.warn(`[trial-story][${requestId}] log insert failed`, e);
    }
  };

  // Parse + validate
  let childName = "";
  let theme = "";
  let age = NaN;
  let language = "ar";
  let customPrompt = "";
  let effectiveFingerprint = `req:${requestId}`;

  let input: ReturnType<typeof parseTrialInput> = null;
  try {
    const raw = await req.json().catch(() => ({}));
    input = parseTrialInput(raw);
    if (!input) {
      await logEvent({ stage: "validation_failed", errorCode: "invalid_input" });
      return json({
        error: "missing_or_invalid_fields",
        message: "اكتب اسم الطفل وموضوع القصة وعمر صحيح (3-12).",
      }, 400, corsHeaders);
    }
    ({ childName, theme, age, language, customPrompt } = input);
    effectiveFingerprint = input.fingerprint.length >= 8 ? input.fingerprint : `ipfp:${ip}`;
  } catch (e) {
    fail("body_parse_failed", { error: e instanceof Error ? e.message : String(e) });
    await logEvent({ stage: "validation_failed", errorCode: "bad_json" });
    return json({
      error: "missing_or_invalid_fields",
      message: "Invalid request.",
    }, 400, corsHeaders);
  }

  const ageBand = ageToBand(age);
  const localInput = { childName, age, ageBand, theme, language };

  // ── Moderation of everything the guest typed. An outage never blocks the
  //    trial, but unmoderated text is never sent to the paid model.
  let moderated = false;
  try {
    const verdict = await moderateText(moderationText(input!),{ language, childAge: age });
    if (!verdict.allowed || verdict.severity === "high" || verdict.severity === "critical") {
      await logEvent({
        stage: "moderation_rejected",
        childName, theme,
        errorCode: `rejected_${verdict.severity}`,
        fingerprint: effectiveFingerprint,
      });
      return json({
        error: "content_rejected",
        message: "المحتوى مش مناسب للأطفال — جرّب موضوع تاني.",
      }, 400, corsHeaders);
    }
    moderated = true;
  } catch (modErr) {
    // soft-fail: continue
    log("moderation_soft_fail", { error: modErr instanceof Error ? modErr.message : String(modErr) });
    await logEvent({
      stage: "moderation_soft_fail",
      childName, theme,
      errorCode: classifyError(modErr),
      fingerprint: effectiveFingerprint,
    });
  }

  // ── Paid-AI gate: site-wide daily budget + moderation must both pass.
  if (!forceLocalReason) {
    // Only spend a budget slot on requests that can actually use the AI.
    const budget = moderated
      ? await checkGlobalBudget("trial-story-ai", envLimit("TRIAL_AI_DAILY_BUDGET", 500))
      : { allowed: false };
    const gate = decideAi({ budget, moderated });
    if (gate.kind === "local") forceLocalReason = gate.reason;
  }

  // ── Phase 1: plan (AI → local fallback)
  let blueprint;
  let fallbackUsed = false;
  if (forceLocalReason) {
    log("local_only", { reason: forceLocalReason });
    await logEvent({
      stage: "ai_skipped",
      childName, theme,
      provider: "local", model: "local-template",
      errorCode: forceLocalReason, fallbackUsed: true,
      fingerprint: effectiveFingerprint,
    });
    blueprint = localBlueprint(localInput);
    fallbackUsed = true;
  } else try {
    log("planning");
    blueprint = await planStory({
      childName, age, ageBand, theme,
      emotionalFocus: [], language,
      customPrompt: customPrompt || undefined,
    });
    log("plan_ok", { title: blueprint.title });
  } catch (planErr) {
    const code = classifyError(planErr);
    fail("planner_failed_using_fallback", { error: planErr instanceof Error ? planErr.message : String(planErr), code });
    await logEvent({
      stage: "planner_failed",
      childName, theme,
      provider: "lovable", model: "auto",
      errorCode: code, fallbackUsed: true,
      fingerprint: effectiveFingerprint,
    });
    blueprint = localBlueprint(localInput);
    fallbackUsed = true;
  }

  // ── Phase 2: write (AI → local fallback)
  let written;
  if (!fallbackUsed) {
    log("writing");
    try {
      written = await writeStory(blueprint, ageBand, language, {
        visualStyle: "Pixar/Ghibli",
        customPrompt: customPrompt || undefined,
        cinematicFields: {
          visualPrompt: false, animationPrompt: false, voiceOver: false,
          dialogue: false, soundEffects: false, backgroundMusic: false,
          imagePrompt: false, videoPrompt: false,
        },
      });
    } catch (writeErr) {
      const code = classifyError(writeErr);
      fail("writer_failed_using_fallback", { error: writeErr instanceof Error ? writeErr.message : String(writeErr), code });
      await logEvent({
        stage: "writer_failed",
        childName, theme,
        provider: "lovable", model: "auto",
        errorCode: code, fallbackUsed: true,
        fingerprint: effectiveFingerprint,
      });
      written = localStory(localInput);
      fallbackUsed = true;
    }
  } else {
    // Planner already fell back — use local writer too.
    written = localStory(localInput);
  }

  // Safety net: written must have pages
  if (!written?.pages?.length) {
    written = localStory(localInput);
    fallbackUsed = true;
  }

  const teaserPages = written.pages.slice(0, TRIAL_PAGES).map((p) => ({
    index: p.index,
    text: p.text,
    emotionTag: p.emotionTag,
    illustrationPrompt: p.illustrationPrompt,
    imageUrl: null as string | null,
  }));
  log("delivered", { totalPages: written.pages.length, teaser: teaserPages.length, fallbackUsed });

  await logEvent({
    stage: fallbackUsed ? "success_fallback" : "success",
    childName, theme,
    pagesCount: teaserPages.length,
    fallbackUsed,
    fingerprint: effectiveFingerprint,
    provider: fallbackUsed ? "local" : "lovable",
    model: fallbackUsed ? "local-template" : "auto",
  });

  return json({
    requestId,
    teaser: true,
    title: written.title,
    pages: teaserPages,
    totalPages: written.pages.length,
    shownPages: teaserPages.length,
    sel_outcome: blueprint.selOutcome,
    fallbackUsed,
  }, 200, corsHeaders);
}
