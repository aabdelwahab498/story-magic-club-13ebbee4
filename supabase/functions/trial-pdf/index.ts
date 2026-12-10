// @ts-nocheck
// trial-pdf — Renders the guest free-trial story into a PDF.
// Anonymous (no auth). Accepts the story payload directly from the client
// (title + pages with text + optional validated data:image/(png|jpeg) URL or
// trusted-storage image URL). Returns base64 PDF inline so we don't need
// storage policies for guests.
//
// Security hardening (Task 2F-1D-A):
//   - All request validation, data-URL size/magic-byte validation, SSRF-safe
//     remote image retrieval, and document byte budgets live in `./handler.ts`
//     + `../_shared/safeImageFetch.ts`.
//   - Zero raw `fetch()` calls on caller-supplied `imageUrl` values exist in
//     this entrypoint.

import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { PDFDocument, StandardFonts, rgb } from "https://esm.sh/pdf-lib@1.17.1";
import fontkit from "https://esm.sh/@pdf-lib/fontkit@1.1.1";
import { buildCorsHeaders, handlePreflight } from "../_shared/cors.ts";
import { resolveHostIpsWithDeno } from "../_shared/dnsResolve.ts";
import { checkRateLimits } from "../_shared/rateLimit.ts";
import { handleTrialPdf, type TrialPdfRenderArgs } from "./handler.ts";

declare const Deno: {
  env: {
    get(key: string): string | undefined;
  };
};

// Unicode font (covers Arabic + Latin) fetched once per cold start from pinned
// Google Fonts static assets.
const UNICODE_FONT_URLS = [
  "https://fonts.gstatic.com/s/notosansarabic/v18/nwpxtLGrOAZMl5nJ_wfgRg3DrWFZWsnVBJ_sS6tlqHHFlhQ5l3sQWIHPqzCfyG2vu3CBFQLaig.ttf",
  "https://fonts.gstatic.com/s/notonaskharabic/v33/RrQ5bpV-9Dd1b1OAGA6M9PkyDuVBePeKNaxcsss0Y7bwvc5krK0z9_Mnuw.ttf",
];
const FONT_FETCH_TIMEOUT_MS = 8_000;
const MAX_FONT_BYTES = 5_000_000;

let unicodeFontBytes: Uint8Array | null = null;
async function loadUnicodeFonts(): Promise<{
  reg: Uint8Array | null;
  bold: Uint8Array | null;
}> {
  if (unicodeFontBytes) {
    return { reg: unicodeFontBytes, bold: unicodeFontBytes };
  }
  for (const url of UNICODE_FONT_URLS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FONT_FETCH_TIMEOUT_MS);
    try {
      const r = await fetch(url, { redirect: "manual", signal: ctrl.signal });
      if (r.ok && r.status === 200) {
        const bytes = new Uint8Array(await r.arrayBuffer());
        if (bytes.byteLength > 0 && bytes.byteLength <= MAX_FONT_BYTES) {
          unicodeFontBytes = bytes;
          break;
        }
      }
    } catch {
      /* try next pinned font source */
    } finally {
      clearTimeout(timer);
    }
  }
  return { reg: unicodeFontBytes, bold: unicodeFontBytes };
}

function needsUnicode(text: string): boolean {
  if (!text) return false;
  return /[^\x00-\xff]/.test(text) || /[\u0600-\u06FF]/.test(text);
}

interface DrawOpts {
  x: number;
  y: number;
  width: number;
  // deno-lint-ignore no-explicit-any
  font: any;
  size: number;
  // deno-lint-ignore no-explicit-any
  color: any;
  lineHeight?: number;
}

// deno-lint-ignore no-explicit-any
function drawWrapped(page: any, text: string, o: DrawOpts) {
  const lh = o.lineHeight ?? o.size * 1.4;
  const words = (text ?? "").split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (o.font.widthOfTextAtSize(test, o.size) > o.width) {
      if (cur) lines.push(cur);
      cur = w;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  let y = o.y;
  for (const line of lines) {
    page.drawText(line, {
      x: o.x,
      y,
      size: o.size,
      font: o.font,
      color: o.color,
    });
    y -= lh;
  }
  return y;
}

async function renderTrialPdf(args: TrialPdfRenderArgs): Promise<Uint8Array> {
  const { title, selStatement, pages } = args;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const { reg: uniBytes, bold: uniBoldBytes } = await loadUnicodeFonts();
  const uniFont = uniBytes
    ? await pdf.embedFont(uniBytes, { subset: true })
    : null;
  const uniBold = uniBoldBytes
    ? await pdf.embedFont(uniBoldBytes, { subset: true })
    : uniFont;

  const pickFont = (text: string, bold = false) => {
    if (needsUnicode(text) && uniFont) {
      return bold ? (uniBold ?? uniFont) : uniFont;
    }
    return bold ? fontBold : font;
  };

  // Cover
  const cover = pdf.addPage([595, 842]);
  cover.drawRectangle({
    x: 0,
    y: 0,
    width: 595,
    height: 842,
    color: rgb(0.06, 0.08, 0.18),
  });
  drawWrapped(cover, title, {
    x: 60,
    y: 600,
    width: 475,
    font: pickFont(title, true),
    size: 34,
    color: rgb(1, 1, 1),
  });
  if (selStatement) {
    drawWrapped(cover, selStatement, {
      x: 60,
      y: 460,
      width: 475,
      font: pickFont(selStatement),
      size: 14,
      color: rgb(0.85, 0.88, 1),
    });
  }
  cover.drawText("Najmah — Starry Tales", {
    x: 60,
    y: 60,
    size: 12,
    font,
    color: rgb(0.7, 0.75, 0.95),
  });

  for (const p of pages) {
    const page = pdf.addPage([595, 842]);
    page.drawRectangle({
      x: 0,
      y: 0,
      width: 595,
      height: 842,
      color: rgb(0.99, 0.98, 0.95),
    });

    let textY = 720;
    if (p.image) {
      try {
        const embedded =
          p.image.format === "png"
            ? await pdf.embedPng(p.image.bytes)
            : await pdf.embedJpg(p.image.bytes);
        const maxW = 475;
        const maxH = 360;
        const ratio = Math.min(maxW / embedded.width, maxH / embedded.height);
        const w = embedded.width * ratio;
        const h = embedded.height * ratio;
        page.drawImage(embedded, {
          x: (595 - w) / 2,
          y: 842 - 60 - h,
          width: w,
          height: h,
        });
        textY = 842 - 60 - h - 30;
      } catch {
        /* fallback to text-only page if image decoding fails */
      }
    }

    const bodyText = p.text ?? "";
    drawWrapped(page, bodyText, {
      x: 60,
      y: textY,
      width: 475,
      font: pickFont(bodyText),
      size: 14,
      color: rgb(0.1, 0.1, 0.15),
      lineHeight: 20,
    });

    page.drawText(`Page ${p.index}`, {
      x: 60,
      y: 40,
      size: 10,
      font,
      color: rgb(0.4, 0.4, 0.5),
    });
    if (p.emotionTag) {
      const tag = p.emotionTag.toUpperCase().slice(0, 20);
      const tagFont = pickFont(tag, true);
      const tw = tagFont.widthOfTextAtSize(tag, 10);
      page.drawText(tag, {
        x: 595 - 60 - tw,
        y: 40,
        size: 10,
        font: tagFont,
        color: rgb(0.4, 0.3, 0.7),
      });
    }
  }

  return await pdf.save();
}

serve(async (req: Request) => {
  const pre = handlePreflight(req);
  if (pre) return pre;

  const corsHeaders = buildCorsHeaders(req);
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const extraTrustedImageHosts =
    Deno.env.get("TRIAL_PDF_TRUSTED_IMAGE_HOSTS") ??
    Deno.env.get("PDF_TRUSTED_IMAGE_HOSTS") ??
    "";

  return await handleTrialPdf(req, {
    supabaseUrl,
    extraTrustedImageHosts,
    corsHeaders,
    checkRateLimit: async (ip: string) => {
      return await checkRateLimits(`ip:${ip}`, "trial-pdf", [
        { windowSec: 60, max: 3, blockSec: 120 },
        { windowSec: 86400, max: 15, blockSec: 3600 },
      ]);
    },
    renderPdf: renderTrialPdf,
    resolveDns: resolveHostIpsWithDeno,
    requirePinnedExternalTransport: true,
  });
});
