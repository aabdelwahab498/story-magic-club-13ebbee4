/**
 * CI-enforced source policy guard for permanently prohibited legacy Edge Functions
 * (Package MEDIA-01 / Lovable P0-SEC-05 alignment).
 *
 * Rejects ANY direct entry under `supabase/functions/` matching a prohibited name:
 *   - files
 *   - non-empty directories
 *   - empty directories
 *   - symlinks (to files, directories, or broken targets)
 *
 * Also verifies:
 *   - `supabase/config.toml` defines no `[functions.<prohibited>]` section
 *   - historical source remains archived under `supabase/retired_functions/`
 *   - remaining local HTTP 410 stubs remain untouched in `supabase/functions/`
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXPECTED_PROHIBITED = [
  "claim-admin",
  "n8n-export-pdf",
  "n8n-story-generate",
  "admin-n8n-settings",
  "paddle-create-catalog",
];

// paddle-verify-catalog is not listed: production already removed it.
const EXPECTED_KEPT_410 = [
  "n8n-integration-status",
  "n8n-export-audio",
  "n8n-export-txt",
];

export function loadCanonicalProhibitedNames(repoRoot) {
  const sharedPath = path.join(
    repoRoot,
    "supabase",
    "functions",
    "_shared",
    "retiredFunctions.ts",
  );
  if (!fs.existsSync(sharedPath)) {
    throw new Error(`Missing canonical registry: ${sharedPath}`);
  }
  const src = fs.readFileSync(sharedPath, "utf8");
  const arrayMatch =
    /export const PROHIBITED_LEGACY_EDGE_FUNCTIONS\s*=\s*\[([\s\S]*?)\]\s*as const/.exec(
      src,
    );
  if (!arrayMatch) {
    throw new Error("Could not parse PROHIBITED_LEGACY_EDGE_FUNCTIONS");
  }
  const names = Array.from(arrayMatch[1].matchAll(/"([a-z0-9-]+)"/g)).map(
    (m) => m[1].toLowerCase(),
  );
  for (const expected of EXPECTED_PROHIBITED) {
    if (!names.includes(expected)) {
      throw new Error(
        `Canonical registry is missing prohibited function: ${expected}`,
      );
    }
  }
  if (names.length !== EXPECTED_PROHIBITED.length) {
    throw new Error(
      `Canonical registry count mismatch: expected ${EXPECTED_PROHIBITED.length}, got ${names.length}`,
    );
  }
  return names;
}

export function scanDeployableFunctionsRoot(
  repoRoot,
  prohibitedNames = loadCanonicalProhibitedNames(repoRoot),
  fsOps = fs,
) {
  const functionsDir = path.join(repoRoot, "supabase", "functions");
  const retiredDir = path.join(repoRoot, "supabase", "retired_functions");
  const configTomlPath = path.join(repoRoot, "supabase", "config.toml");

  const prohibitedSet = new Set(prohibitedNames.map((n) => n.toLowerCase()));
  const deployableViolations = [];
  const configViolations = [];
  const archiveViolations = [];
  const kept410Violations = [];

  if (!fsOps.existsSync(functionsDir)) {
    throw new Error(`Missing functions directory: ${functionsDir}`);
  }

  for (const dirent of fsOps.readdirSync(functionsDir, { withFileTypes: true })) {
    const lowerName = dirent.name.toLowerCase();
    if (!prohibitedSet.has(lowerName)) continue;

    const fullPath = path.join(functionsDir, dirent.name);
    const stat = fsOps.lstatSync(fullPath);

    let entryKind = "other";
    let childCount = 0;
    if (stat.isSymbolicLink()) {
      entryKind = "symlink";
    } else if (stat.isFile()) {
      entryKind = "file";
    } else if (stat.isDirectory()) {
      const children = fsOps.readdirSync(fullPath);
      childCount = children.length;
      entryKind = childCount === 0 ? "empty_directory" : "directory";
    }

    deployableViolations.push({
      name: dirent.name,
      path: path.relative(repoRoot, fullPath),
      entryKind,
      childCount,
    });
  }

  if (fsOps.existsSync(configTomlPath)) {
    const configText = fsOps.readFileSync(configTomlPath, "utf8");
    const sectionRe = /^\s*\[\s*functions\.([A-Za-z0-9_-]+)\s*\]/gm;
    let m;
    while ((m = sectionRe.exec(configText)) !== null) {
      const configuredName = (m[1] ?? "").trim().toLowerCase();
      if (prohibitedSet.has(configuredName)) {
        configViolations.push(configuredName);
      }
    }
  }

  for (const fnName of prohibitedNames) {
    for (const fileName of ["index.ts", "handler.ts"]) {
      const p = path.join(retiredDir, fnName, fileName);
      if (!fsOps.existsSync(p)) {
        archiveViolations.push(path.relative(repoRoot, p));
      }
    }
  }

  for (const keptName of EXPECTED_KEPT_410) {
    const indexPath = path.join(functionsDir, keptName, "index.ts");
    if (!fsOps.existsSync(indexPath)) {
      kept410Violations.push(path.relative(repoRoot, indexPath));
    }
  }

  return {
    ok:
      deployableViolations.length === 0 &&
      configViolations.length === 0 &&
      archiveViolations.length === 0 &&
      kept410Violations.length === 0,
    prohibitedNames,
    deployableViolations,
    configViolations,
    archiveViolations,
    kept410Violations,
  };
}

function main() {
  const __filename = fileURLToPath(import.meta.url);
  const repoRoot = path.resolve(path.dirname(__filename), "..");
  const report = scanDeployableFunctionsRoot(repoRoot);

  if (!report.ok) {
    console.error("[retired-functions-guard] FAILED");
    for (const v of report.deployableViolations) {
      console.error(
        `  - deployable violation (${v.entryKind}, children=${v.childCount}): ${v.path}`,
      );
    }
    for (const c of report.configViolations) {
      console.error(`  - supabase/config.toml prohibited section: [functions.${c}]`);
    }
    for (const a of report.archiveViolations) {
      console.error(`  - missing archived retired file: ${a}`);
    }
    for (const k of report.kept410Violations) {
      console.error(`  - missing kept legacy 410 stub: ${k}`);
    }
    process.exit(1);
  }

  console.log(
    `[retired-functions-guard] OK — 0 prohibited entries under supabase/functions (${report.prohibitedNames.length} retired archived, ${EXPECTED_KEPT_410.length} legacy 410 stubs preserved).`,
  );
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectExecution) {
  main();
}
