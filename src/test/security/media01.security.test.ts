/**
 * NAJMAH Package MEDIA-01 Security & Functional Preservation Suite
 *
 * Covers:
 *   1. Five-name Edge Function retirement & deployable-root source guards
 *      (preserving the 4 remaining HTTP 410 functions and retired archives).
 *   2. Shared secure media resolver (`_shared/storageUrlCore.ts`,
 *      `_shared/safeImageFetch.ts`, `_shared/byokCore.ts`, `_shared/dnsResolve.ts`)
 *      against SSRF, DNS rebinding, private/metadata/wildcard hosts, traversal,
 *      cross-owner leakage, unassociated media, and `credentials: "omit"`.
 *   3. Private `story-images` authenticated `.download()`, expired signed URLs,
 *      DB-associated legacy paths, and ownership checks across `export-story-pdf`,
 *      `export-story-epub`, `batch-download-stories`, `trial-pdf`, and
 *      `illustrate-story`.
 *   4. Guest `trial-pdf` isolation (disallowing private `story-images` &
 *      relative storage paths while preserving inline `data:image/*` & public assets).
 *   5. `illustrate-story` provider hardening (rejecting caller `base_url` /
 *      `baseUrl` / unsupported `provider`, DNS rebinding, malformed API keys,
 *      zero BYOK fallback, and credit/quota preservation).
 */

import { execFileSync } from "node:child_process";
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  PROHIBITED_LEGACY_EDGE_FUNCTIONS,
  REMAINING_LEGACY_410_EDGE_FUNCTIONS,
  assertNotProhibitedEdgeFunction,
  findProhibitedConfigTomlSections,
  isProhibitedLegacyEdgeFunction,
} from "../../../supabase/functions/_shared/retiredFunctions.ts";
import { scanDeployableFunctionsRoot } from "../../../scripts/check-retired-functions.mjs";
import {
  PRIVATE_STORAGE_BUCKETS,
  PUBLIC_STORAGE_BUCKETS,
  resolveStorageDeliveryUrl,
  resolveVerifiedStoryStorageRef,
} from "../../../supabase/functions/_shared/storageUrlCore.ts";
import {
  fetchSafeImageBytes,
  isPrivateOrIpHost,
  prevalidateStoryImageRef,
  resolveSafeStoryImageBytes,
  verifyPublicHostnameDns,
} from "../../../supabase/functions/_shared/safeImageFetch.ts";
import {
  TRUSTED_IMAGE_HOSTS,
  fetchTrustedProvider,
} from "../../../supabase/functions/_shared/byokCore.ts";
import { resolveHostIpsWithDeno } from "../../../supabase/functions/_shared/dnsResolve.ts";

import {
  handleBatchDownloadStories,
  resolveVerifiedStorageObject,
  type BatchDownloadDeps,
} from "../../../supabase/functions/batch-download-stories/handler.ts";
import {
  handleExportStoryEpub,
  type EpubArchiveEntry,
  type ExportStoryEpubDeps,
} from "../../../supabase/functions/export-story-epub/handler.ts";
import {
  handleExportStoryPdf,
  type ExportStoryPdfDeps,
} from "../../../supabase/functions/export-story-pdf/handler.ts";
import {
  handleTrialPdf,
  resolveTrialPageImage,
  type TrialPdfDeps,
} from "../../../supabase/functions/trial-pdf/handler.ts";
import {
  handleIllustrateStory,
  type IllustrateStoryDeps,
} from "../../../supabase/functions/illustrate-story/handler.ts";

import { handleRequest as handleRetiredClaimAdmin } from "../../../supabase/retired_functions/claim-admin/handler.ts";
import { handleN8nExportPdf as handleRetiredN8nExportPdf } from "../../../supabase/retired_functions/n8n-export-pdf/handler.ts";
import { handleN8nStoryGenerate as handleRetiredN8nStoryGenerate } from "../../../supabase/retired_functions/n8n-story-generate/handler.ts";
import { handleAdminN8nSettings as handleRetiredAdminN8nSettings } from "../../../supabase/retired_functions/admin-n8n-settings/handler.ts";
import { handleRequest as handleRetiredPaddleCreateCatalog } from "../../../supabase/retired_functions/paddle-create-catalog/handler.ts";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const FUNCTIONS_ROOT = path.join(REPO_ROOT, "supabase", "functions");
const RETIRED_ROOT = path.join(REPO_ROOT, "supabase", "retired_functions");

const SUPABASE_URL = "https://obafpnloxexvyiodpsxz.supabase.co";
const ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anon.public";
const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const VICTIM_ID = "22222222-2222-4222-8222-222222222222";
const STORY_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JOB_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);
const VALID_PDF_BYTES = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n");
const VALID_MP3_BYTES = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x10]);
const VALID_EPUB_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
const SVG_SPOOF_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

const VALID_PNG_DATA_URL = `data:image/png;base64,${toBase64(VALID_PNG_BYTES)}`;
const SVG_DATA_URL = `data:image/svg+xml;base64,${toBase64(SVG_SPOOF_BYTES)}`;

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function makeBlob(bytes: Uint8Array, type = "application/octet-stream"): Blob {
  return {
    size: bytes.byteLength,
    type,
    arrayBuffer: async () => bytes.slice().buffer,
  } as unknown as Blob;
}

function makeQueryChain(rows: unknown[], opts: { singleRow?: unknown } = {}) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  const applyFilters = () =>
    rows.filter((r) =>
      filters.every((fn) => fn(r as Record<string, unknown>)),
    );

  const chain: Record<string, unknown> = {
    select: () => chain,
    insert: () => chain,
    update: () => chain,
    upsert: () => chain,
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);
      return chain;
    },
    neq: (col: string, val: unknown) => {
      filters.push((r) => r[col] !== val);
      return chain;
    },
    in: (col: string, vals: unknown[]) => {
      filters.push((r) => vals.includes(r[col]));
      return chain;
    },
    contains: () => chain,
    order: () => chain,
    limit: async () => ({ data: applyFilters(), error: null }),
    maybeSingle: async () => ({
      data: opts.singleRow ?? applyFilters()[0] ?? null,
      error: null,
    }),
    single: async () => ({
      data: opts.singleRow ?? applyFilters()[0] ?? null,
      error: null,
    }),
    then: (
      onFulfilled?: (val: { data: unknown[]; error: null }) => unknown,
      onRejected?: (err: unknown) => unknown,
    ) => Promise.resolve({ data: applyFilters(), error: null }).then(onFulfilled, onRejected),
  };
  return chain;
}

describe("MEDIA-01 — 1. Five-name Edge Function retirement & source guards", () => {
  it("retires the exact 5 prohibited functions from deployable root while preserving retired archives and remaining 410 endpoints", async () => {
    expect([...PROHIBITED_LEGACY_EDGE_FUNCTIONS]).toEqual([
      "claim-admin",
      "n8n-export-pdf",
      "n8n-story-generate",
      "admin-n8n-settings",
      "paddle-create-catalog",
    ]);

    for (const fnName of PROHIBITED_LEGACY_EDGE_FUNCTIONS) {
      expect(isProhibitedLegacyEdgeFunction(fnName)).toBe(true);
      expect(isProhibitedLegacyEdgeFunction(` ${fnName.toUpperCase()} `)).toBe(true);
      expect(() => assertNotProhibitedEdgeFunction(fnName)).toThrow(
        /Prohibited legacy Edge Function/,
      );

      // Deployable root must contain zero files for retired functions.
      const deployableDir = path.join(FUNCTIONS_ROOT, fnName);
      if (existsSync(deployableDir)) {
        const entries = readdirSync(deployableDir);
        expect(entries).toEqual([]);
      }

      // Retired archive must preserve index.ts + handler.ts.
      const retiredDir = path.join(RETIRED_ROOT, fnName);
      expect(existsSync(path.join(retiredDir, "index.ts"))).toBe(true);
      expect(existsSync(path.join(retiredDir, "handler.ts"))).toBe(true);
    }

    // Remaining 4 local 410 stubs remain untouched in deployable root.
    for (const keptName of REMAINING_LEGACY_410_EDGE_FUNCTIONS) {
      expect(isProhibitedLegacyEdgeFunction(keptName)).toBe(false);
      expect(() => assertNotProhibitedEdgeFunction(keptName)).not.toThrow();
      expect(existsSync(path.join(FUNCTIONS_ROOT, keptName, "index.ts"))).toBe(true);
    }

    // Retired handlers remain strictly fail-closed 410 if ever invoked directly.
    const retiredCalls = [
      handleRetiredClaimAdmin(new Request("https://edge.local/claim-admin", { method: "POST" })),
      handleRetiredN8nExportPdf(new Request("https://edge.local/n8n-export-pdf", { method: "POST" })),
      handleRetiredN8nStoryGenerate(new Request("https://edge.local/n8n-story-generate", { method: "POST" })),
      handleRetiredAdminN8nSettings(new Request("https://edge.local/admin-n8n-settings", { method: "POST" })),
      handleRetiredPaddleCreateCatalog(new Request("https://edge.local/paddle-create-catalog", { method: "POST" })),
    ];
    for (const res of retiredCalls) {
      expect(res.status).toBe(410);
    }
  });

  it("enforces strict source guard against files, directories, empty directories, symlinks, config.toml, and CI workflow", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "najmah-retired-guard-"));
    try {
      const fnRoot = path.join(tmpRoot, "supabase", "functions");
      const retiredRoot = path.join(tmpRoot, "supabase", "retired_functions");
      mkdirSync(path.join(fnRoot, "_shared"), { recursive: true });
      writeFileSync(
        path.join(fnRoot, "_shared", "retiredFunctions.ts"),
        readRepoFile("supabase/functions/_shared/retiredFunctions.ts"),
      );
      for (const fn of PROHIBITED_LEGACY_EDGE_FUNCTIONS) {
        mkdirSync(path.join(retiredRoot, fn), { recursive: true });
        writeFileSync(path.join(retiredRoot, fn, "index.ts"), "// retired\n");
        writeFileSync(path.join(retiredRoot, fn, "handler.ts"), "// retired\n");
      }
      for (const kept of REMAINING_LEGACY_410_EDGE_FUNCTIONS) {
        mkdirSync(path.join(fnRoot, kept), { recursive: true });
        writeFileSync(path.join(fnRoot, kept, "index.ts"), "// kept 410\n");
      }

      // 1. Prohibited file directly under supabase/functions
      writeFileSync(path.join(fnRoot, "claim-admin"), "// invalid file\n");
      // 2. Prohibited non-empty directory
      mkdirSync(path.join(fnRoot, "n8n-export-pdf"), { recursive: true });
      writeFileSync(path.join(fnRoot, "n8n-export-pdf", "index.ts"), "// non-empty\n");
      // 3. Prohibited EMPTY directory
      mkdirSync(path.join(fnRoot, "admin-n8n-settings"), { recursive: true });
      // 4. Prohibited symlink (tested with real symlink when OS permits, and
      //    always verified via injected `lstatSync` symlink descriptor for portability).
      const symlinkPath = path.join(fnRoot, "paddle-create-catalog");
      let createdRealSymlink = false;
      const targetDir = path.join(tmpRoot, "symlink-target");
      mkdirSync(targetDir, { recursive: true });
      try {
        symlinkSync(targetDir, symlinkPath, "dir");
        createdRealSymlink = true;
      } catch {
        createdRealSymlink = false;
      }

      // 5. Prohibited [functions.<name>] inside supabase/config.toml
      writeFileSync(
        path.join(tmpRoot, "supabase", "config.toml"),
        "[functions.n8n-story-generate]\nverify_jwt = false\n",
      );

      const report = scanDeployableFunctionsRoot(tmpRoot);
      expect(report.ok).toBe(false);
      expect(report.configViolations).toEqual(["n8n-story-generate"]);
      const kindsByName = Object.fromEntries(
        report.deployableViolations.map((v: { name: string; entryKind: string }) => [
          v.name,
          v.entryKind,
        ]),
      );
      expect(kindsByName["claim-admin"]).toBe("file");
      expect(kindsByName["n8n-export-pdf"]).toBe("directory");
      expect(kindsByName["admin-n8n-settings"]).toBe("empty_directory");
      if (createdRealSymlink) {
        expect(kindsByName["paddle-create-catalog"]).toBe("symlink");
      }

      // Deterministic symlink classification verification regardless of OS symlink privileges.
      const vfsReport = scanDeployableFunctionsRoot(
        tmpRoot,
        [...PROHIBITED_LEGACY_EDGE_FUNCTIONS],
        {
          ...fs,
          readdirSync: ((p: fs.PathLike, opts?: unknown) => {
            if (path.resolve(String(p)) === path.resolve(fnRoot)) {
              return [
                ...fs.readdirSync(p, opts as { withFileTypes: true }),
                ...(createdRealSymlink
                  ? []
                  : [{ name: "paddle-create-catalog" } as fs.Dirent]),
              ];
            }
            return fs.readdirSync(p, opts as { withFileTypes: true });
          }) as typeof fs.readdirSync,
          lstatSync: ((p: fs.PathLike) => {
            if (path.resolve(String(p)) === path.resolve(symlinkPath)) {
              return {
                isSymbolicLink: () => true,
                isFile: () => false,
                isDirectory: () => false,
              } as fs.Stats;
            }
            return fs.lstatSync(p);
          }) as typeof fs.lstatSync,
        },
      );
      const vfsKinds = Object.fromEntries(
        vfsReport.deployableViolations.map(
          (v: { name: string; entryKind: string }) => [v.name, v.entryKind],
        ),
      );
      expect(vfsKinds["paddle-create-catalog"]).toBe("symlink");
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }

    // Production config.toml has zero prohibited entries.
    expect(findProhibitedConfigTomlSections(readRepoFile("supabase/config.toml"))).toEqual([]);

    // Any prohibited path still in HEAD's index prior to commit MUST already be absent on disk.
    const trackedLines = execFileSync("git", ["ls-files", "supabase/functions"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    })
      .split(/\r?\n/)
      .filter(Boolean);
    for (const relPath of trackedLines) {
      const fnSegment = relPath.split("/")[2]?.toLowerCase() ?? "";
      if (isProhibitedLegacyEdgeFunction(fnSegment)) {
        expect(existsSync(path.join(REPO_ROOT, relPath))).toBe(false);
      }
    }

    // CI enforces the script in frontend-ci and not inside backend-ci subdir.
    const ciYaml = readRepoFile(".github/workflows/ci.yml");
    expect(ciYaml).toContain("node scripts/check-retired-functions.mjs");
    expect(ciYaml.indexOf("frontend-ci:")).toBeLessThan(
      ciYaml.indexOf("node scripts/check-retired-functions.mjs"),
    );

    // Real workspace scan enforces zero files/symlinks; under CI empty dirs fail too.
    const liveReport = scanDeployableFunctionsRoot(REPO_ROOT);
    expect(liveReport.configViolations).toEqual([]);
    expect(liveReport.archiveViolations).toEqual([]);
    expect(liveReport.kept410Violations).toEqual([]);
    for (const v of liveReport.deployableViolations) {
      expect(v.entryKind).toBe("empty_directory");
    }
    if (process.env.CI === "true") {
      expect(liveReport.ok).toBe(true);
    }
  });

  it("wires shared DNS rebinding protection & connection-target guard into target Edge entrypoints", () => {
    for (const entry of [
      "supabase/functions/export-story-pdf/index.ts",
      "supabase/functions/export-story-epub/index.ts",
      "supabase/functions/trial-pdf/index.ts",
      "supabase/functions/illustrate-story/index.ts",
    ]) {
      const code = readRepoFile(entry);
      expect(code).toContain("resolveHostIpsWithDeno");
      expect(code).toContain("resolveDns: resolveHostIpsWithDeno");
      if (entry !== "supabase/functions/illustrate-story/index.ts") {
        expect(code).toContain("requirePinnedExternalTransport: true");
      }
    }
    expect(readRepoFile("supabase/functions/illustrate-story/index.ts")).toContain("supabaseUrl");
  });
});

describe("MEDIA-01 — 2. Shared secure media resolver, bucket taxonomy & DNS rebinding defenses", () => {
  it("matches the production 13-private / 2-public bucket baseline and rejects SSRF, wildcard DNS & traversal", async () => {
    expect(PRIVATE_STORAGE_BUCKETS.size).toBe(13);
    expect(PUBLIC_STORAGE_BUCKETS.size).toBe(2);
    expect(PRIVATE_STORAGE_BUCKETS.has("story-images")).toBe(true);
    expect(PUBLIC_STORAGE_BUCKETS.has("video-thumbnails")).toBe(true);
    expect(PUBLIC_STORAGE_BUCKETS.has("story-music")).toBe(true);

    for (const host of [
      "127.0.0.1",
      "169.254.169.254",
      "10.0.0.1.nip.io",
      "metadata.sslip.io",
      "local.xip.io",
      "app.localtest.me",
      "sub.lvh.me",
      "[::ffff:127.0.0.1]",
      "0x7f000001",
    ]) {
      expect(isPrivateOrIpHost(host)).toBe(true);
    }

    // DNS rebinding to private/loopback/metadata/empty fails closed BEFORE fetchFn.
    for (const dnsResult of [
      ["127.0.0.1"],
      ["169.254.169.254"],
      ["10.20.30.40"],
      ["172.16.5.1"],
      ["192.168.1.50"],
      ["::1"],
      ["fe80::1"],
      [],
    ]) {
      const res = await verifyPublicHostnameDns(
        "cdn.trusted.example",
        async () => dnsResult,
      );
      expect(res.ok).toBe(false);
    }
    const dnsErrRes = await verifyPublicHostnameDns(
      "cdn.trusted.example",
      async () => {
        throw new Error("nxdomain");
      },
    );
    expect(dnsErrRes).toEqual({ ok: false, reason: "dns_rebinding_blocked" });

    // `resolveHostIpsWithDeno` fails closed when Deno.resolveDns is unavailable.
    await expect(resolveHostIpsWithDeno("cdn.trusted.example")).rejects.toThrow(
      /dns_resolver_unavailable/,
    );

    // Outbound remote fetch sends `credentials: "omit"` and aborts before fetch on DNS rebinding.
    const fetchSpy = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(VALID_PNG_BYTES, {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
    );
    const blockedFetch = await fetchSafeImageBytes(
      "https://cdn.trusted.example/image.png",
      {
        extraTrustedHosts: ["cdn.trusted.example"],
        fetchFn: fetchSpy as unknown as typeof fetch,
        resolveDns: async () => ["169.254.169.254"],
      },
    );
    expect(blockedFetch).toEqual({ ok: false, reason: "dns_rebinding_blocked" });
    expect(fetchSpy).not.toHaveBeenCalled();

    const okFetch = await fetchSafeImageBytes(
      "https://cdn.trusted.example/image.png",
      {
        extraTrustedHosts: ["cdn.trusted.example"],
        fetchFn: fetchSpy as unknown as typeof fetch,
        resolveDns: async () => ["93.184.216.34"],
      },
    );
    expect(okFetch.ok).toBe(true);
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({
      credentials: "omit",
      redirect: "manual",
    });

    // When running in Edge Runtime (`requirePinnedExternalTransport: true` without IP-pinned transport),
    // arbitrary external CDN hosts in `extraTrustedHosts` MUST fail closed before connecting.
    const callsBeforePinCheck = fetchSpy.mock.calls.length;
    const unpinnedExternalPre = prevalidateStoryImageRef(
      "https://cdn.trusted.example/image.png",
      {
        supabaseUrl: SUPABASE_URL,
        extraTrustedHosts: ["cdn.trusted.example"],
        requirePinnedExternalTransport: true,
      },
    );
    expect(unpinnedExternalPre).toEqual({
      ok: false,
      reason: "connection_target_unpinned",
    });
    const unpinnedExternalFetch = await fetchSafeImageBytes(
      "https://cdn.trusted.example/image.png",
      {
        supabaseUrl: SUPABASE_URL,
        extraTrustedHosts: ["cdn.trusted.example"],
        requirePinnedExternalTransport: true,
        fetchFn: fetchSpy as unknown as typeof fetch,
        resolveDns: async () => ["93.184.216.34"],
      },
    );
    expect(unpinnedExternalFetch).toEqual({
      ok: false,
      reason: "connection_target_unpinned",
    });
    expect(fetchSpy.mock.calls.length).toBe(callsBeforePinCheck);

    // Same-origin Supabase URL (`video-thumbnails`) remains supported under `requirePinnedExternalTransport: true`.
    const sameOriginFetch = await fetchSafeImageBytes(
      `${SUPABASE_URL}/storage/v1/object/public/video-thumbnails/guest/sample.png`,
      {
        supabaseUrl: SUPABASE_URL,
        allowedStorageBuckets: ["video-thumbnails"],
        requirePinnedExternalTransport: true,
        fetchFn: fetchSpy as unknown as typeof fetch,
        resolveDns: async () => ["104.18.30.10"],
      },
    );
    expect(sameOriginFetch.ok).toBe(true);

    // `verifyPublicHostnameDns` automatically enforces `Deno.resolveDns` inside Deno runtime
    // even when `resolveDns` param is omitted, failing closed if unavailable or returning private IPs.
    const origDeno = (globalThis as { Deno?: unknown }).Deno;
    try {
      (globalThis as { Deno?: unknown }).Deno = {
        resolveDns: async () => ["169.254.169.254"],
      };
      await expect(verifyPublicHostnameDns("api.openai.com")).resolves.toEqual({
        ok: false,
        reason: "dns_rebinding_blocked",
      });

      (globalThis as { Deno?: unknown }).Deno = {};
      await expect(verifyPublicHostnameDns("api.openai.com")).resolves.toEqual({
        ok: false,
        reason: "dns_rebinding_blocked",
      });

      (globalThis as { Deno?: unknown }).Deno = {
        resolveDns: async (_h: string, recordType: "A" | "AAAA") => {
          if (recordType === "AAAA") throw new Error("NotFound");
          return ["104.18.30.10"];
        },
      };
      await expect(verifyPublicHostnameDns("api.openai.com")).resolves.toEqual({
        ok: true,
      });
    } finally {
      if (origDeno === undefined) {
        delete (globalThis as { Deno?: unknown }).Deno;
      } else {
        (globalThis as { Deno?: unknown }).Deno = origDeno;
      }
    }
  });

  it("enforces ownership vs DB-associated legacy paths and downloads private buckets without unauthenticated HTTP", async () => {
    // Client-supplied unassociated path (2-segment without leading ownerId, or 1-segment) MUST fail closed.
    expect(
      prevalidateStoryImageRef("legacy-dir/legacy-unprefixed.png", {
        supabaseUrl: SUPABASE_URL,
        storyOwnerId: OWNER_ID,
        storyId: STORY_ID,
        allowRelativeStoragePath: true,
      }),
    ).toEqual({ ok: false, reason: "unowned_or_unassociated_media" });
    expect(
      prevalidateStoryImageRef(`${OWNER_ID}/p1.png`, {
        supabaseUrl: SUPABASE_URL,
        storyOwnerId: OWNER_ID,
        storyId: STORY_ID,
        allowRelativeStoragePath: true,
      }),
    ).toEqual({ ok: true, kind: "storage" });
    expect(
      resolveVerifiedStoryStorageRef("legacy-dir/legacy-unprefixed.png", {
        allowedBuckets: new Set(["story-images"]),
        defaultBucket: "story-images",
        expectedOrigin: SUPABASE_URL,
        storyOwnerId: OWNER_ID,
        storyId: STORY_ID,
      }),
    ).toEqual({ ok: false, reason: "unowned_or_unassociated_media" });
    expect(
      resolveVerifiedStoryStorageRef("legacy-unprefixed.png", {
        allowedBuckets: new Set(["story-images"]),
        defaultBucket: "story-images",
        expectedOrigin: SUPABASE_URL,
        storyOwnerId: OWNER_ID,
        storyId: STORY_ID,
      }),
    ).toEqual({ ok: false, reason: "untrusted_storage_path" });

    // Verified DB record allows legacy non-user-prefixed path inside the owned bucket.
    expect(
      resolveVerifiedStoryStorageRef("legacy/page-1.png", {
        allowedBuckets: new Set(["story-images"]),
        defaultBucket: "story-images",
        expectedOrigin: SUPABASE_URL,
        storyOwnerId: OWNER_ID,
        storyId: STORY_ID,
        associatedWithVerifiedStoryRecord: true,
      }),
    ).toEqual({
      ok: true,
      bucket: "story-images",
      objectPath: "legacy/page-1.png",
      isUrl: false,
      ownershipMode: "db_associated_legacy",
    });

    // Foreign user ID MUST STILL fail closed even with DB association!
    expect(
      resolveVerifiedStoryStorageRef(`${VICTIM_ID}/page-1.png`, {
        allowedBuckets: new Set(["story-images"]),
        defaultBucket: "story-images",
        expectedOrigin: SUPABASE_URL,
        storyOwnerId: OWNER_ID,
        storyId: STORY_ID,
        associatedWithVerifiedStoryRecord: true,
      }),
    ).toEqual({ ok: false, reason: "cross_user_storage_object_blocked" });

    // Authenticated `.download()` resolves private `story-images` paths & expired signed URLs with zero HTTP calls.
    const downloadCalls: Array<{ bucket: string; path: string }> = [];
    const fetchSpy = vi.fn();
    const mockStorage = {
      getBucket: async () => ({ data: { public: false }, error: null }),
      from: (bucket: string) => ({
        download: async (objPath: string) => {
          downloadCalls.push({ bucket, path: objPath });
          return { data: makeBlob(VALID_PNG_BYTES, "image/png"), error: null };
        },
        getPublicUrl: (objPath: string) => ({
          data: { publicUrl: `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${objPath}` },
        }),
        createSignedUrl: async (objPath: string) => ({
          data: {
            signedUrl: `${SUPABASE_URL}/storage/v1/object/sign/${bucket}/${objPath}?token=fresh`,
          },
          error: null,
        }),
      }),
    };

    const expiredPrivateUrl = `${SUPABASE_URL}/storage/v1/object/sign/story-images/${OWNER_ID}/${STORY_ID}/page-1.png?token=expired-123`;
    const resolved = await resolveSafeStoryImageBytes(expiredPrivateUrl, {
      supabaseUrl: SUPABASE_URL,
      storage: mockStorage,
      storyOwnerId: OWNER_ID,
      storyId: STORY_ID,
      allowRelativeStoragePath: true,
      allowBucketPrefixedPath: true,
      fetchFn: fetchSpy as unknown as typeof fetch,
      resolveDns: async () => ["104.18.30.10"],
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.source).toBe("storage");
      expect(resolved.bucket).toBe("story-images");
      expect(resolved.objectPath).toBe(`${OWNER_ID}/${STORY_ID}/page-1.png`);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(downloadCalls).toEqual([
      { bucket: "story-images", path: `${OWNER_ID}/${STORY_ID}/page-1.png` },
    ]);

    // Relative storage paths MUST NEVER fall back to HTTP when `.download` is absent.
    const noDownloadRes = await resolveSafeStoryImageBytes(
      `${OWNER_ID}/page-1.png`,
      {
        supabaseUrl: SUPABASE_URL,
        storyOwnerId: OWNER_ID,
        allowRelativeStoragePath: true,
        fetchFn: fetchSpy as unknown as typeof fetch,
      },
    );
    expect(noDownloadRes).toEqual({
      ok: false,
      reason: "storage_download_unavailable",
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // `resolveStorageDeliveryUrl` signs private buckets for authorized DB-associated legacy paths.
    const delivery = await resolveStorageDeliveryUrl(
      mockStorage,
      "story-images",
      "legacy/page-1.png",
      { expectedOwnerId: OWNER_ID, allowVerifiedLegacyPath: true },
    );
    expect(delivery.ok).toBe(true);
    expect(delivery.signed).toBe(true);
    expect(delivery.url).toContain("/storage/v1/object/sign/story-images/legacy/page-1.png");
  });
});

describe("MEDIA-01 — 3. Export handlers (PDF, EPUB, batch ZIP, guest trial-pdf)", () => {
  it("export-story-pdf: resolves private story-images & DB-associated legacy paths via .download() and blocks SSRF/cross-user/DNS-rebound client refs", async () => {
    const downloads: Array<{ bucket: string; path: string }> = [];
    const inserts: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.fn();

    const makeDeps = (extra: Partial<ExportStoryPdfDeps> = {}): ExportStoryPdfDeps => ({
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: ANON_KEY,
      extraTrustedImageHosts: "cdn.trusted.example",
      corsHeaders: { "Access-Control-Allow-Origin": "*" },
      verifyUserToken: async () => ({ id: OWNER_ID }),
      checkRateLimit: async () => ({ allowed: true }),
      createAdminClient: () => ({
        rpc: async (fn: string) => {
          if (fn === "has_paid_feature") return { data: true, error: null };
          if (fn === "has_role") return { data: false, error: null };
          return { data: null, error: null };
        },
        from: (table: string) => {
          if (table === "ai_story_history") {
            return {
              ...makeQueryChain([
                {
                  id: STORY_ID,
                  user_id: OWNER_ID,
                  title: "Private Story",
                  pages: [
                    {
                      page_number: 1,
                      text: "Page one",
                      image_url: `${OWNER_ID}/p1.png`,
                    },
                    {
                      page_number: 2,
                      text: "Page two",
                      image_url: `${SUPABASE_URL}/storage/v1/object/sign/story-images/legacy-folder/p2.png?token=expired`,
                    },
                  ],
                  generated_story: null,
                  language: "en",
                  pdf_url: null,
                  child_profile_id: null,
                },
              ]),
            };
          }
          if (table === "generated_illustrations") {
            return makeQueryChain([]);
          }
          if (table === "exports") {
            return {
              insert: (row: Record<string, unknown>) => {
                inserts.push(row);
                return {
                  select: () => ({
                    single: async () => ({ data: { id: "exp-1" }, error: null }),
                  }),
                };
              },
              update: () => ({
                eq: async () => ({ error: null }),
              }),
            };
          }
          return makeQueryChain([]);
        },
        storage: {
          getBucket: async () => ({ data: { public: false }, error: null }),
          from: (bucket: string) => ({
            download: async (objPath: string) => {
              downloads.push({ bucket, path: objPath });
              return { data: makeBlob(VALID_PNG_BYTES, "image/png"), error: null };
            },
            upload: async () => ({ error: null }),
            createSignedUrl: async (objPath: string) => ({
              data: { signedUrl: `${SUPABASE_URL}/storage/v1/object/sign/${bucket}/${objPath}?token=ok` },
              error: null,
            }),
          }),
        },
      }),
      renderPdf: async (args) => {
        expect(args.pages).toHaveLength(2);
        expect(args.pages[0].image?.format).toBe("png");
        expect(args.pages[1].image?.format).toBe("png");
        return VALID_PDF_BYTES;
      },
      fetchFn: fetchSpy as unknown as typeof fetch,
      resolveDns: async () => ["104.18.30.10"],
      ...extra,
    });

    // Positive saved-story PDF export on private story-images + legacy DB ref.
    const okRes = await handleExportStoryPdf(
      new Request("https://edge.local/export-story-pdf", {
        method: "POST",
        headers: { Authorization: "Bearer user-jwt", "Content-Type": "application/json" },
        body: JSON.stringify({ storyId: STORY_ID }),
      }),
      makeDeps(),
    );
    expect(okRes.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(downloads).toEqual([
      { bucket: "story-images", path: `${OWNER_ID}/p1.png` },
      { bucket: "story-images", path: "legacy-folder/p2.png" },
    ]);

    // Negative client-supplied cross-user storage ref & DNS-rebound URL -> 400 BEFORE DB insert!
    const insertsBefore = inserts.length;
    const crossUserRes = await handleExportStoryPdf(
      new Request("https://edge.local/export-story-pdf", {
        method: "POST",
        headers: { Authorization: "Bearer user-jwt", "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Hijack",
          pages: [
            {
              page_number: 1,
              text: "x",
              image_url: `${SUPABASE_URL}/storage/v1/object/public/story-images/${VICTIM_ID}/secret.png`,
            },
          ],
        }),
      }),
      makeDeps(),
    );
    expect(crossUserRes.status).toBe(400);
    expect(await crossUserRes.json()).toMatchObject({
      error: "invalid_image_url",
      reason: "cross_user_storage_object_blocked",
    });

    const reboundRes = await handleExportStoryPdf(
      new Request("https://edge.local/export-story-pdf", {
        method: "POST",
        headers: { Authorization: "Bearer user-jwt", "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Rebound",
          pages: [
            {
              page_number: 1,
              text: "x",
              image_url: "https://cdn.trusted.example/rebound.png",
            },
          ],
        }),
      }),
      makeDeps({ resolveDns: async () => ["127.0.0.1"] }),
    );
    expect(reboundRes.status).toBe(400);
    expect(await reboundRes.json()).toMatchObject({
      error: "invalid_image_url",
      reason: "dns_rebinding_blocked",
    });
    expect(inserts.length).toBe(insertsBefore);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("export-story-epub: resolves private story-images via .download(), preserves EPUB archive, and blocks DNS rebinding", async () => {
    const downloads: Array<{ bucket: string; path: string }> = [];
    const fetchSpy = vi.fn();
    let capturedEntries: EpubArchiveEntry[] = [];

    const deps: ExportStoryEpubDeps = {
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: ANON_KEY,
      extraTrustedImageHosts: "cdn.trusted.example",
      corsHeaders: { "Access-Control-Allow-Origin": "*" },
      verifyUserToken: async () => ({ id: OWNER_ID }),
      checkRateLimit: async () => ({ allowed: true }),
      createAdminClient: () => ({
        rpc: async () => ({ data: true, error: null }),
        from: (table: string) => {
          if (table === "user_roles") return makeQueryChain([{ role: "user" }]);
          if (table === "ai_story_history") {
            return makeQueryChain([
              {
                id: STORY_ID,
                user_id: OWNER_ID,
                title: "EPUB Story",
                language: "en",
                pages: [
                  { text: "One", image_url: `${OWNER_ID}/epub-1.png` },
                  { text: "Two", image_url: "https://cdn.trusted.example/rebind.png" },
                  { text: "Three", image_url: `${VICTIM_ID}/stolen.png` },
                ],
                generated_story: null,
              },
            ]);
          }
          if (table === "generated_illustrations") return makeQueryChain([]);
          return makeQueryChain([]);
        },
        storage: {
          getBucket: async () => ({ data: { public: false }, error: null }),
          from: (bucket: string) => ({
            download: async (objPath: string) => {
              downloads.push({ bucket, path: objPath });
              return { data: makeBlob(VALID_PNG_BYTES, "image/png"), error: null };
            },
            upload: async () => ({ error: null }),
            createSignedUrl: async (objPath: string) => ({
              data: { signedUrl: `${SUPABASE_URL}/storage/v1/object/sign/${bucket}/${objPath}?token=epub` },
              error: null,
            }),
          }),
        },
      }),
      packEpubZip: async (entries) => {
        capturedEntries = entries;
        return VALID_EPUB_BYTES;
      },
      fetchFn: fetchSpy as unknown as typeof fetch,
      resolveDns: async (host) =>
        host === "cdn.trusted.example" ? ["169.254.169.254"] : ["104.18.30.10"],
    };

    const res = await handleExportStoryEpub(
      new Request("https://edge.local/export-story-epub", {
        method: "POST",
        headers: { Authorization: "Bearer user-jwt", "Content-Type": "application/json" },
        body: JSON.stringify({ storyId: STORY_ID }),
      }),
      deps,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.epubUrl).toContain("/storage/v1/object/sign/story-epubs/");
    expect(downloads).toEqual([
      { bucket: "story-images", path: `${OWNER_ID}/epub-1.png` },
    ]);
    // Rebound remote image and cross-user victim image are never fetched or embedded.
    expect(fetchSpy).not.toHaveBeenCalled();
    const imageEntries = capturedEntries.filter((e) => e.path.startsWith("OEBPS/images/"));
    expect(imageEntries).toHaveLength(1);
  });

  it("batch-download-stories: supports verified DB-associated legacy paths while blocking unassociated/cross-user direct paths", async () => {
    expect(
      resolveVerifiedStorageObject("legacy-pdfs/legacy-export.pdf", "pdf", {
        supabaseUrl: SUPABASE_URL,
        storyOwnerId: OWNER_ID,
        storyId: STORY_ID,
      }),
    ).toEqual({
      ok: false,
      reason: "cross_user_storage_object_blocked",
    });

    const story2Id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const jobUpdates: Array<Record<string, unknown>> = [];
    let packedPaths: string[] = [];

    const deps: BatchDownloadDeps = {
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: ANON_KEY,
      corsHeaders: { "Access-Control-Allow-Origin": "*" },
      verifyUserToken: async () => ({ id: OWNER_ID }),
      checkRateLimit: async () => ({ allowed: true }),
      createAdminClient: () => ({
        rpc: async () => ({ data: true, error: null }),
        from: (table: string) => {
          if (table === "user_roles") return makeQueryChain([{ role: "user" }]);
          if (table === "ai_story_history") {
            return makeQueryChain([
              {
                id: STORY_ID,
                user_id: OWNER_ID,
                title: "Legacy Audio PDF",
                pages: [{ text: "Story text" }],
                generated_story: null,
                language: "en",
                pdf_url: "legacy-pdfs/story.pdf",
                audio_url: `${SUPABASE_URL}/storage/v1/object/public/story-audio/${VICTIM_ID}/stolen.mp3`,
                child_id: null,
              },
              {
                id: story2Id,
                user_id: OWNER_ID,
                title: "Valid Audio Story",
                pages: [{ text: "Second story text" }],
                generated_story: null,
                language: "en",
                pdf_url: `${OWNER_ID}/story2.pdf`,
                audio_url: "legacy-audio/story2.mp3",
                child_id: null,
              },
            ]);
          }
          if (table === "batch_export_jobs") {
            return {
              insert: () => ({
                select: () => ({
                  single: async () => ({ data: { id: JOB_ID }, error: null }),
                }),
              }),
              update: (patch: Record<string, unknown>) => {
                jobUpdates.push(patch);
                return { eq: () => ({ eq: async () => ({ error: null }) }) };
              },
            };
          }
          return makeQueryChain([]);
        },
        storage: {
          from: (bucket: string) => ({
            download: async (objPath: string) => {
              if (
                bucket === "story-pdfs" &&
                (objPath === "legacy-pdfs/story.pdf" ||
                  objPath === `${OWNER_ID}/story2.pdf`)
              ) {
                return { data: makeBlob(VALID_PDF_BYTES, "application/pdf"), error: null };
              }
              if (bucket === "story-audio" && objPath === "legacy-audio/story2.mp3") {
                return { data: makeBlob(VALID_MP3_BYTES, "audio/mpeg"), error: null };
              }
              return { data: null, error: { message: "not found" } };
            },
            upload: async () => ({ error: null }),
            createSignedUrl: async (objPath: string) => ({
              data: { signedUrl: `${SUPABASE_URL}/storage/v1/object/sign/story-bundles/${objPath}?token=zip` },
              error: null,
            }),
          }),
        },
      }),
      packZip: async (entries) => {
        packedPaths = entries.map((e) => e.path);
        return VALID_EPUB_BYTES;
      },
    };

    const res = await handleBatchDownloadStories(
      new Request("https://edge.local/batch-download-stories", {
        method: "POST",
        headers: { Authorization: "Bearer user-jwt", "Content-Type": "application/json" },
        body: JSON.stringify({
          storyIds: [STORY_ID, story2Id],
          formats: ["pdf", "mp3", "txt"],
        }),
      }),
      deps,
    );
    expect(res.status).toBe(200);
    expect(packedPaths.some((p) => p.endsWith(".pdf"))).toBe(true);
    expect(packedPaths.some((p) => p.endsWith(".txt"))).toBe(true);
    expect(packedPaths.some((p) => p.endsWith("Valid_Audio_Story.mp3"))).toBe(true);
    expect(packedPaths.some((p) => p.endsWith("Legacy_Audio_PDF.mp3"))).toBe(false);
    const lastUpdate = jobUpdates[jobUpdates.length - 1];
    expect(lastUpdate.status).toBe("completed");
    expect(lastUpdate.failed_items).toEqual([
      {
        storyId: STORY_ID,
        title: "Legacy Audio PDF",
        format: "mp3",
        reason: "cross_user_storage_object_blocked",
      },
    ]);
  });

  it("trial-pdf: forbids private story-images & relative storage paths for guests while preserving inline data:image/* & video-thumbnails", async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/video-thumbnails/guest/sample.png")) {
        return new Response(VALID_PNG_BYTES, {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return new Response("not found", { status: 404 });
    });

    // Reject private `story-images` URL & relative paths cleanly without outbound fetch.
    for (const privateRef of [
      `${SUPABASE_URL}/storage/v1/object/public/story-images/${OWNER_ID}/secret.png`,
      `${SUPABASE_URL}/storage/v1/object/sign/story-images/${OWNER_ID}/secret.png?token=sig`,
      `story-images/${OWNER_ID}/secret.png`,
      `${OWNER_ID}/secret.png`,
      `${SUPABASE_URL}/storage/v1/object/public/user-backups/x.png`,
      SVG_DATA_URL,
    ]) {
      const r = await resolveTrialPageImage(privateRef, {
        supabaseUrl: SUPABASE_URL,
        fetchFn: fetchSpy as unknown as typeof fetch,
      });
      expect(r.ok).toBe(false);
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // End-to-end guest request: embeds data: URL + public video-thumbnails, drops private story-images.
    let renderedPages: Array<{ index: number; hasImage: boolean }> = [];
    const deps: TrialPdfDeps = {
      supabaseUrl: SUPABASE_URL,
      extraTrustedImageHosts: "cdn.trusted.example",
      corsHeaders: { "Access-Control-Allow-Origin": "*" },
      checkRateLimit: async () => ({ allowed: true }),
      renderPdf: async (args) => {
        renderedPages = args.pages.map((p) => ({
          index: p.index,
          hasImage: p.image !== null,
        }));
        return VALID_PDF_BYTES;
      },
      fetchFn: fetchSpy as unknown as typeof fetch,
      resolveDns: async (host) =>
        host === "cdn.trusted.example" ? ["127.0.0.1"] : ["104.18.30.10"],
    };

    const res = await handleTrialPdf(
      new Request("https://edge.local/trial-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Guest Trial",
          pages: [
            { index: 1, text: "Inline data image", imageUrl: VALID_PNG_DATA_URL },
            {
              index: 2,
              text: "Public trial thumbnail",
              imageUrl: `${SUPABASE_URL}/storage/v1/object/public/video-thumbnails/guest/sample.png`,
            },
            {
              index: 3,
              text: "Private story image must be blocked",
              imageUrl: `${SUPABASE_URL}/storage/v1/object/public/story-images/${OWNER_ID}/p1.png`,
            },
            {
              index: 4,
              text: "DNS rebinding extra host must be blocked",
              imageUrl: "https://cdn.trusted.example/rebind.png",
            },
          ],
        }),
      }),
      deps,
    );
    expect(res.status).toBe(200);
    expect(renderedPages).toEqual([
      { index: 1, hasImage: true },
      { index: 2, hasImage: true },
      { index: 3, hasImage: false },
      { index: 4, hasImage: false },
    ]);
    // Only page 2 triggered fetch (page 3 private bucket & page 4 DNS rebinding blocked pre-fetch).
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("MEDIA-01 — 4. illustrate-story BYOK, provider override, DNS rebinding & legacy storage reuse", () => {
  function makeIllustrateDeps(extra: Partial<IllustrateStoryDeps> = {}): IllustrateStoryDeps {
    return {
      getCorsHeaders: () => ({ "Access-Control-Allow-Origin": "*" }),
      handlePreflight: () => null,
      supabaseUrl: SUPABASE_URL,
      supabaseAnonKey: ANON_KEY,
      lovableApiKey: "lovable_test_key_valid_length_1234",
      authenticateUser: async () => ({ userId: OWNER_ID }),
      checkRateLimits: async () => ({ allowed: true, remaining: 5, retryAfter: 0 }),
      hasValidImageByok: async () => false,
      loadUserImageKeys: async () => [],
      getAdminClient: () => ({
        from: (table: string) => {
          if (table === "user_roles") return makeQueryChain([{ role: "user" }]);
          if (table === "ai_story_history") {
            return makeQueryChain([
              { id: STORY_ID, user_id: OWNER_ID, child_profile_id: null },
            ]);
          }
          if (table === "generated_illustrations") {
            return makeQueryChain([
              {
                story_id: STORY_ID,
                user_id: OWNER_ID,
                page_index: 1,
                image_url: "legacy/story-p1.png",
                status: "ready",
              },
            ]);
          }
          if (table === "illustration_idempotency") {
            return {
              ...makeQueryChain([]),
              upsert: async () => ({ error: null }),
            };
          }
          return {
            ...makeQueryChain([]),
            insert: async () => ({ error: null }),
            upsert: async () => ({ error: null }),
          };
        },
        rpc: async (fn: string) => {
          if (fn === "consume_illustration_batch_credits") {
            return { data: { ok: true, charged: true, balance: 90 }, error: null };
          }
          if (fn === "refund_illustration_batch_credits") {
            return { data: { ok: true, refunded: true, balance: 100 }, error: null };
          }
          return { data: { ok: true }, error: null };
        },
        storage: {
          getBucket: async () => ({ data: { public: false }, error: null }),
          from: (bucket: string) => ({
            upload: async () => ({ error: null }),
            createSignedUrl: async (objPath: string) => ({
              data: {
                signedUrl: `${SUPABASE_URL}/storage/v1/object/sign/${bucket}/${objPath}?token=signed`,
              },
              error: null,
            }),
            getPublicUrl: (objPath: string) => ({
              data: { publicUrl: `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${objPath}` },
            }),
          }),
        },
      }),
      ...extra,
    };
  }

  it("rejects caller-supplied custom base_url/provider overrides with 400 before rate limits or provider calls", async () => {
    const fetchSpy = vi.fn();
    const deps = makeIllustrateDeps({ fetchImpl: fetchSpy as unknown as typeof fetch });

    for (const overridePayload of [
      { base_url: "https://evil.example/v1/images" },
      { baseUrl: "http://169.254.169.254/latest/meta-data" },
      { pages: [{ index: 1, illustrationPrompt: "Owl", baseUrl: "https://evil.example" }] },
    ]) {
      const res = await handleIllustrateStory(
        new Request("https://edge.local/illustrate-story", {
          method: "POST",
          headers: { Authorization: "Bearer user-jwt", "Content-Type": "application/json" },
          body: JSON.stringify({
            trigger: "user",
            storyId: STORY_ID,
            pages: [{ index: 1, illustrationPrompt: "Owl" }],
            ...overridePayload,
          }),
        }),
        deps,
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "custom_base_url_not_allowed" });
    }

    const badProviderRes = await handleIllustrateStory(
      new Request("https://edge.local/illustrate-story", {
        method: "POST",
        headers: { Authorization: "Bearer user-jwt", "Content-Type": "application/json" },
        body: JSON.stringify({
          trigger: "user",
          storyId: STORY_ID,
          provider: "pollinations",
          pages: [{ index: 1, illustrationPrompt: "Owl" }],
        }),
      }),
      deps,
    );
    expect(badProviderRes.status).toBe(400);
    expect(await badProviderRes.json()).toEqual({ error: "provider_not_allowed" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks DNS rebinding & malformed BYOK API keys before sending secrets and resolves DB-associated legacy story-images paths", async () => {
    const fetchSpy = vi.fn();

    // 1. Direct provider DNS rebinding check in `fetchTrustedProvider`
    const reboundProvider = await fetchTrustedProvider(
      fetchSpy as unknown as typeof fetch,
      "https://api.openai.com/v1/images/generations",
      TRUSTED_IMAGE_HOSTS,
      { method: "POST", headers: { Authorization: "Bearer sk-secret-123456789012345" } },
      5000,
      async () => ["10.0.0.1"],
    );
    expect(reboundProvider).toEqual({ ok: false, reason: "dns_rebinding_blocked" });
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. Malformed API key (CRLF/newline injection) never touches fetchImpl.
    const badKeyRes = await handleIllustrateStory(
      new Request("https://edge.local/illustrate-story", {
        method: "POST",
        headers: { Authorization: "Bearer user-jwt", "Content-Type": "application/json" },
        body: JSON.stringify({
          trigger: "user",
          storyId: STORY_ID,
          pages: [{ index: 2, illustrationPrompt: "A starry desert sky" }],
        }),
      }),
      makeIllustrateDeps({
        hasValidImageByok: async () => true,
        loadUserImageKeys: async () => [
          {
            provider: "openai",
            apiKey: "sk-validprefix-0000\r\nX-Injected: evil",
          },
        ],
        fetchImpl: fetchSpy as unknown as typeof fetch,
      }),
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(badKeyRes.status).toBe(200);
    const badKeyText = await badKeyRes.text();
    expect(badKeyText).not.toContain("X-Injected");
    expect(badKeyText).not.toContain("sk-validprefix");
    const badKeyJson = JSON.parse(badKeyText) as {
      illustrations: Array<{ index: number; status: string; imageUrl: string | null; error?: string }>;
    };
    const page2Result = badKeyJson.illustrations.find((item) => item.index === 2);
    expect(page2Result).toEqual({
      index: 2,
      imageUrl: null,
      status: "failed",
      error: "provider_unavailable",
    });

    // 3. Reused DB-associated legacy `story-images` path on owned story resolves to fresh signed URL.
    const reuseRes = await handleIllustrateStory(
      new Request("https://edge.local/illustrate-story", {
        method: "POST",
        headers: { Authorization: "Bearer user-jwt", "Content-Type": "application/json" },
        body: JSON.stringify({
          trigger: "user",
          storyId: STORY_ID,
          pages: [{ index: 1, illustrationPrompt: "Owl" }],
        }),
      }),
      makeIllustrateDeps({ fetchImpl: fetchSpy as unknown as typeof fetch }),
    );
    expect(reuseRes.status).toBe(200);
    const reuseBody = await reuseRes.json();
    expect(reuseBody.reused).toBe(true);
    expect(reuseBody.illustrations[0].imageUrl).toContain(
      "/storage/v1/object/sign/story-images/legacy/story-p1.png?token=signed",
    );
  });
});
