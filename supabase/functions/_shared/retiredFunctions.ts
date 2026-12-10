/**
 * Authoritative registry of permanently prohibited legacy Edge Functions
 * retired from the deployable `supabase/functions/` root (Package MEDIA-01).
 *
 * Production commit 20438c2 removed these five endpoints from deployable roots
 * so the Supabase Edge Gateway returns HTTP 404. Historical fail-closed HTTP 410
 * stubs are preserved strictly outside `supabase/functions/` under
 * `supabase/retired_functions/`.
 */

export const PROHIBITED_LEGACY_EDGE_FUNCTIONS = [
  "claim-admin",
  "n8n-export-pdf",
  "n8n-story-generate",
  "admin-n8n-settings",
  "paddle-create-catalog",
] as const;

export type ProhibitedLegacyEdgeFunction =
  (typeof PROHIBITED_LEGACY_EDGE_FUNCTIONS)[number];

export const PROHIBITED_LEGACY_EDGE_FUNCTION_SET: ReadonlySet<string> = new Set(
  PROHIBITED_LEGACY_EDGE_FUNCTIONS,
);

/**
 * Other legacy Edge Functions intentionally kept unchanged in
 * `supabase/functions/` pending coordinated remote cleanup.
 * `paddle-verify-catalog` is not listed: production already removed it.
 */
export const REMAINING_LEGACY_410_EDGE_FUNCTIONS = [
  "n8n-integration-status",
  "n8n-export-audio",
  "n8n-export-txt",
] as const;

export function isProhibitedLegacyEdgeFunction(name: unknown): boolean {
  if (typeof name !== "string") return false;
  return PROHIBITED_LEGACY_EDGE_FUNCTION_SET.has(name.trim().toLowerCase());
}

export function assertNotProhibitedEdgeFunction(name: string): void {
  if (isProhibitedLegacyEdgeFunction(name)) {
    throw new Error(`Prohibited legacy Edge Function cannot be activated: ${name}`);
  }
}

/**
 * Parses `[functions.<name>]` sections in `supabase/config.toml` and returns
 * any prohibited legacy Edge Function names still configured there.
 */
export function findProhibitedConfigTomlSections(configTomlText: string): string[] {
  if (typeof configTomlText !== "string" || !configTomlText) return [];
  const matches: string[] = [];
  const sectionRe = /^\s*\[\s*functions\.([A-Za-z0-9_-]+)\s*\]/gm;
  let m: RegExpExecArray | null;
  while ((m = sectionRe.exec(configTomlText)) !== null) {
    const fnName = (m[1] ?? "").trim().toLowerCase();
    if (PROHIBITED_LEGACY_EDGE_FUNCTION_SET.has(fnName)) {
      matches.push(fnName);
    }
  }
  return matches;
}
