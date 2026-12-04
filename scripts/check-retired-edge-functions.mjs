import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const RETIRED_EDGE_FUNCTIONS = Object.freeze([
  "claim-admin",
  "n8n-export-pdf",
  "n8n-story-generate",
  "admin-n8n-settings",
  "paddle-create-catalog",
]);

/**
 * Return prohibited entries directly under the auto-discovered functions root.
 * Any filesystem entry is rejected, including files, directories and symlinks.
 */
export function findRetiredEdgeFunctionEntries(functionsRoot) {
  return readdirSync(functionsRoot, { withFileTypes: true })
    .map((entry) => entry.name)
    .filter((name) => RETIRED_EDGE_FUNCTIONS.includes(name))
    .sort();
}

function run() {
  const functionsRoot = path.resolve(process.argv[2] ?? "supabase/functions");
  const prohibited = findRetiredEdgeFunctionEntries(functionsRoot);

  if (prohibited.length > 0) {
    console.error(
      `Retired Edge Function sources are prohibited: ${prohibited.join(", ")}`,
    );
    process.exitCode = 1;
    return;
  }

  console.log("Edge Function source policy passed: all five retired names are absent.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run();
}
