// export-story-pdf — Production PDF export for saved or client-supplied stories.
//
// Security hardening (Task 2F-1A — Fix C2):
//   - All authentication, unconditional paid-feature gating, unconditional
//     `storyId` ownership verification, scoped `ai_story_history` updates, and
//     SSRF-hardened image fetching live in `./handler.ts` +
//     `../_shared/safeImageFetch.ts`.
//   - Zero raw `fetch()` calls on caller- or DB-supplied image URLs remain in
//     this entrypoint.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { PDFDocument, rgb } from "https://esm.sh/pdf-lib@1.17.1";
import fontkit from "https://esm.sh/@pdf-lib/fontkit@1.1.1";
import { corsHeaders } from "../_shared/cors.ts";
import { resolveHostIpsWithDeno } from "../_shared/dnsResolve.ts";
import { checkRateLimit } from "../_shared/rateLimit.ts";
import {
  handleExportStoryPdf,
  normalizeText,
  type StoryPdfAdminClient,
  type StoryPdfRenderArgs,
} from "./handler.ts";

const FONT_FILES = {
  arabic: new URL("./fonts/NotoSansArabic-Regular.ttf", import.meta.url),
  arabicBold: new URL("./fonts/NotoSansArabic-Bold.ttf", import.meta.url),
  latin: new URL("./fonts/NotoSans-Regular.ttf", import.meta.url),
  latinBold: new URL("./fonts/NotoSans-Bold.ttf", import.meta.url),
};
const FONT_URLS = {
  arabic:
    "https://cdn.jsdelivr.net/fontsource/fonts/noto-sans-arabic@latest/arabic-400-normal.ttf",
  arabicBold:
    "https://cdn.jsdelivr.net/fontsource/fonts/noto-sans-arabic@latest/arabic-700-normal.ttf",
  latin:
    "https://cdn.jsdelivr.net/fontsource/fonts/noto-sans@latest/latin-400-normal.ttf",
  latinBold:
    "https://cdn.jsdelivr.net/fontsource/fonts/noto-sans@latest/latin-700-normal.ttf",
};
const FONT_FETCH_TIMEOUT_MS = 8_000;
const MAX_FONT_BYTES = 5_000_000;

function hasArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

const ARABIC_FORMS: Record<string, [string, string, string?, string?]> = {
  "ء": ["ﺀ", "ﺀ"], "آ": ["ﺁ", "ﺂ"], "أ": ["ﺃ", "ﺄ"], "ؤ": ["ﺅ", "ﺆ"], "إ": ["ﺇ", "ﺈ"], "ئ": ["ﺉ", "ﺊ", "ﺋ", "ﺌ"],
  "ا": ["ﺍ", "ﺎ"], "ب": ["ﺏ", "ﺐ", "ﺑ", "ﺒ"], "ة": ["ﺓ", "ﺔ"], "ت": ["ﺕ", "ﺖ", "ﺗ", "ﺘ"], "ث": ["ﺙ", "ﺚ", "ﺛ", "ﺜ"],
  "ج": ["ﺝ", "ﺞ", "ﺟ", "ﺠ"], "ح": ["ﺡ", "ﺢ", "ﺣ", "ﺤ"], "خ": ["ﺥ", "ﺦ", "ﺧ", "ﺨ"], "د": ["ﺩ", "ﺪ"], "ذ": ["ﺫ", "ﺬ"],
  "ر": ["ﺭ", "ﺮ"], "ز": ["ﺯ", "ﺰ"], "س": ["ﺱ", "ﺲ", "ﺳ", "ﺴ"], "ش": ["ﺵ", "ﺶ", "ﺷ", "ﺸ"], "ص": ["ﺹ", "ﺺ", "ﺻ", "ﺼ"],
  "ض": ["ﺽ", "ﺾ", "ﺿ", "ﻀ"], "ط": ["ﻁ", "ﻂ", "ﻃ", "ﻄ"], "ظ": ["ﻅ", "ﻆ", "ﻇ", "ﻈ"], "ع": ["ﻉ", "ﻊ", "ﻋ", "ﻌ"], "غ": ["ﻍ", "ﻎ", "ﻏ", "ﻐ"],
  "ف": ["ﻑ", "ﻒ", "ﻓ", "ﻔ"], "ق": ["ﻕ", "ﻖ", "ﻗ", "ﻘ"], "ك": ["ﻙ", "ﻚ", "ﻛ", "ﻜ"], "ل": ["ﻝ", "ﻞ", "ﻟ", "ﻠ"], "م": ["ﻡ", "ﻢ", "ﻣ", "ﻤ"],
  "ن": ["ﻥ", "ﻦ", "ﻧ", "ﻨ"], "ه": ["ﻩ", "ﻪ", "ﻫ", "ﻬ"], "و": ["ﻭ", "ﻮ"], "ى": ["ﻯ", "ﻰ"], "ي": ["ﻱ", "ﻲ", "ﻳ", "ﻴ"],
  "لا": ["ﻻ", "ﻼ"], "لآ": ["ﻵ", "ﻶ"], "لأ": ["ﻷ", "ﻸ"], "لإ": ["ﻹ", "ﻺ"],
};

function canJoinBefore(ch: string): boolean {
  const forms = ARABIC_FORMS[ch];
  return !!forms && !!forms[1];
}

function canJoinAfter(ch: string): boolean {
  const forms = ARABIC_FORMS[ch];
  return !!forms && !!forms[2];
}

function stripArabicMarks(text: string): string {
  return text.replace(/[\u064B-\u065F\u0670]/g, "");
}

function shapeArabicRun(run: string): string {
  const chars = Array.from(stripArabicMarks(run));
  const shaped: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];
    if (ch === "ل" && next && ["ا", "أ", "إ", "آ"].includes(next)) {
      const prev = chars[i - 1];
      const joinsPrev = !!prev && canJoinAfter(prev);
      const ligatureKey = `ل${next}`;
      const forms = ARABIC_FORMS[ligatureKey] ?? ARABIC_FORMS["لا"];
      shaped.push(joinsPrev ? forms[1] : forms[0]);
      i++;
      continue;
    }
    const forms = ARABIC_FORMS[ch];
    if (!forms) {
      shaped.push(ch);
      continue;
    }
    const prev = chars[i - 1];
    const nextCh = chars[i + 1];
    const joinsPrev = !!prev && canJoinAfter(prev) && canJoinBefore(ch);
    const joinsNext = !!nextCh && canJoinAfter(ch) && canJoinBefore(nextCh);
    if (joinsPrev && joinsNext && forms[3]) shaped.push(forms[3]);
    else if (joinsPrev) shaped.push(forms[1]);
    else if (joinsNext && forms[2]) shaped.push(forms[2]);
    else shaped.push(forms[0]);
  }
  return shaped.join("");
}

function shapeForPdf(text: string): string {
  // pdf-lib does not run Arabic shaping/bidi. Convert Arabic letters into their
  // presentation forms, then reverse the visual run for left-to-right drawing.
  if (!hasArabic(text)) return text;
  const shaped = text.replace(/[\u0600-\u06FF\u064B-\u065F\u0670]+/g, (run) =>
    shapeArabicRun(run),
  );
  return Array.from(shaped).reverse().join("");
}

function wrap(
  text: string,
  font: { widthOfTextAtSize: (t: string, s: number) => number },
  size: number,
  maxWidth: number,
): string[] {
  const paragraphs = normalizeText(text).split(/\n{2,}/).filter(Boolean);
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = "";
    for (const word of words) {
      const tentative = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(shapeForPdf(tentative), size) > maxWidth && line) {
        lines.push(line);
        line = word;
      } else if (font.widthOfTextAtSize(shapeForPdf(word), size) > maxWidth) {
        if (line) lines.push(line);
        let chunk = "";
        for (const ch of Array.from(word)) {
          const test = `${chunk}${ch}`;
          if (font.widthOfTextAtSize(shapeForPdf(test), size) > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else chunk = test;
        }
        line = chunk;
      } else {
        line = tentative;
      }
    }
    if (line) lines.push(line);
    lines.push("");
  }
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

async function loadFont(file: URL, fallbackUrl: string): Promise<Uint8Array> {
  try {
    return await Deno.readFile(file);
  } catch (localError) {
    console.warn(
      "[export-story-pdf] bundled font unavailable; using pinned CDN fallback",
      localError instanceof Error ? localError.message : localError,
    );
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FONT_FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(fallbackUrl, {
        method: "GET",
        redirect: "manual",
        signal: ctrl.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => {});
        throw new Error("font_redirect_blocked");
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`font_fetch_failed_${response.status}`);
      }
      const len = Number(response.headers.get("content-length") || "0");
      if (Number.isFinite(len) && len > MAX_FONT_BYTES) {
        await response.body?.cancel().catch(() => {});
        throw new Error("font_too_large");
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > MAX_FONT_BYTES) {
        throw new Error("font_too_large");
      }
      return bytes;
    } finally {
      clearTimeout(timer);
    }
  }
}

async function renderStoryPdf(args: StoryPdfRenderArgs): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);

  const [fontBytes, boldBytes, latinBytes, latinBoldBytes] = await Promise.all([
    loadFont(FONT_FILES.arabic, FONT_URLS.arabic),
    loadFont(FONT_FILES.arabicBold, FONT_URLS.arabicBold),
    loadFont(FONT_FILES.latin, FONT_URLS.latin),
    loadFont(FONT_FILES.latinBold, FONT_URLS.latinBold),
  ]);
  const font = await doc.embedFont(fontBytes, { subset: true });
  const bold = await doc.embedFont(boldBytes, { subset: true });
  const latinFont = await doc.embedFont(latinBytes, { subset: true });
  const latinBold = await doc.embedFont(latinBoldBytes, { subset: true });

  const pageW = 595;
  const pageH = 842;
  const margin = 50;
  const textSize = hasArabic(
    `${args.title}\n${args.pages.map((p) => p.text).join("\n")}`,
  )
    ? 15
    : 14;

  const cover = doc.addPage([pageW, pageH]);
  cover.drawRectangle({
    x: 0,
    y: 0,
    width: pageW,
    height: pageH,
    color: rgb(0.05, 0.09, 0.2),
  });
  const titleBold = hasArabic(args.title) ? bold : latinBold;
  const titleLines = wrap(args.title, titleBold, 28, pageW - margin * 2).slice(
    0,
    6,
  );
  let coverY = pageH - 190;
  for (const line of titleLines) {
    const shaped = shapeForPdf(line);
    const lineFont = hasArabic(line) ? bold : latinBold;
    const x = hasArabic(line)
      ? pageW - margin - lineFont.widthOfTextAtSize(shaped, 28)
      : margin;
    cover.drawText(shaped, {
      x,
      y: coverY,
      size: 28,
      font: lineFont,
      color: rgb(1, 0.95, 0.72),
    });
    coverY -= 40;
  }
  if (args.childName) {
    const childLine = hasArabic(args.childName)
      ? args.childName
      : `for ${args.childName}`;
    const shaped = shapeForPdf(childLine);
    const childFont = hasArabic(childLine) ? font : latinFont;
    const x = hasArabic(childLine)
      ? pageW - margin - childFont.widthOfTextAtSize(shaped, 18)
      : margin;
    cover.drawText(shaped, {
      x,
      y: coverY - 20,
      size: 18,
      font: childFont,
      color: rgb(1, 1, 1),
    });
  }
  cover.drawText("Najmah Story Studio", {
    x: margin,
    y: 58,
    size: 11,
    font: latinFont,
    color: rgb(0.78, 0.84, 1),
  });

  for (const p of args.pages) {
    const page = doc.addPage([pageW, pageH]);
    page.drawRectangle({
      x: 0,
      y: 0,
      width: pageW,
      height: pageH,
      color: rgb(0.99, 0.98, 0.95),
    });
    let cursorY = pageH - margin;

    if (p.image) {
      try {
        const img =
          p.image.format === "png"
            ? await doc.embedPng(p.image.bytes)
            : await doc.embedJpg(p.image.bytes);
        const maxImgW = pageW - margin * 2;
        const maxImgH = 300;
        const scale = Math.min(maxImgW / img.width, maxImgH / img.height, 1);
        const w = img.width * scale;
        const h = img.height * scale;
        page.drawImage(img, {
          x: (pageW - w) / 2,
          y: cursorY - h,
          width: w,
          height: h,
        });
        cursorY -= h + 20;
      } catch (imageErr) {
        console.warn("[export-story-pdf] image embed skipped", imageErr);
      }
    }

    page.drawText(`Page ${p.pageNumber}`, {
      x: margin,
      y: cursorY,
      size: 10,
      font: latinFont,
      color: rgb(0.38, 0.38, 0.45),
    });
    if (p.emotionTag) {
      const label = p.emotionTag.toUpperCase();
      page.drawText(label, {
        x: pageW - margin - Math.min(180, latinBold.widthOfTextAtSize(label, 10)),
        y: cursorY,
        size: 10,
        font: latinBold,
        color: rgb(0.35, 0.25, 0.62),
      });
    }
    cursorY -= 28;

    const bodyFont = hasArabic(p.text) ? font : latinFont;
    const lines = wrap(p.text, bodyFont, textSize, pageW - margin * 2);
    for (const line of lines) {
      if (cursorY < margin) break;
      const shaped = shapeForPdf(line);
      const lineFont = hasArabic(line) ? font : latinFont;
      const x = hasArabic(line)
        ? pageW - margin - lineFont.widthOfTextAtSize(shaped, textSize)
        : margin;
      page.drawText(shaped, {
        x,
        y: cursorY,
        size: textSize,
        font: lineFont,
        color: rgb(0.1, 0.1, 0.15),
      });
      cursorY -= textSize + 7;
    }
  }

  return await doc.save({ useObjectStreams: true });
}

Deno.serve(async (req) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const extraTrustedImageHosts = Deno.env.get("PDF_TRUSTED_IMAGE_HOSTS") ?? "";

  return await handleExportStoryPdf(req, {
    supabaseUrl,
    supabaseAnonKey,
    extraTrustedImageHosts,
    corsHeaders,
    verifyUserToken: async (token: string) => {
      if (!supabaseUrl || !supabaseAnonKey) return null;
      const userClient = createClient(supabaseUrl, supabaseAnonKey, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await userClient.auth.getUser(token);
      if (error || !data?.user?.id) return null;
      return { id: data.user.id };
    },
    checkRateLimit: async (userId: string) =>
      await checkRateLimit(`u:${userId}`, "export-story-pdf", {
        windowSec: 3600,
        max: 8,
        blockSec: 600,
      }),
    createAdminClient: () =>
      createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }) as unknown as StoryPdfAdminClient,
    renderPdf: renderStoryPdf,
    resolveDns: resolveHostIpsWithDeno,
    requirePinnedExternalTransport: true,
  });
});
