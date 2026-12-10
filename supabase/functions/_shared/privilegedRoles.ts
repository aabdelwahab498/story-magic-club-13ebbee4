/**
 * Shared Stage A-compatible privileged role, bearer-token, and resource-path
 * validation helpers for Supabase Edge Functions.
 *
 * Pure Web-Standard TypeScript (no Deno globals, no remote URL imports, no
 * `console.*` logging) so the exact same authorization logic executes in
 * Supabase Edge Functions (Deno) and in Vitest security tests (Node/jsdom).
 *
 * Stage A RBAC compatibility invariant:
 *   - Authorized administrative roles are strictly `"owner"` and `"admin"`,
 *     matching Stage A SQL `public.is_admin_or_owner()` (deprecated
 *     `"super_admin"` is excluded).
 *   - SQL queries NEVER filter by the `"owner"` enum literal (no
 *     `.eq("role", "owner")` or `.in("role", ["owner", ...])`), preventing
 *     Postgres `22P02` invalid enum value errors on pre-Stage A databases
 *     where `"owner"` has not yet been added to `public.app_role`.
 *   - Single-user checks filter strictly by `.eq("user_id", userId)` and check
 *     `PRIVILEGED_ROLES` in TypeScript.
 *   - Recipient-list queries exclude the baseline `"user"` role (present both
 *     pre- and post-Stage A) via `.neq("role", "user")` and filter
 *     `PRIVILEGED_ROLES` + deduplicate `user_id` values in TypeScript.
 */
import { isSafeUserId, timingSafeEqual } from "./backupAuth.ts";

/** Authoritative Stage A privileged administrative roles. */
export const PRIVILEGED_ROLES: ReadonlySet<string> = new Set([
  "owner",
  "admin",
]);

/** Safe identifier pattern for story IDs, backup IDs, and UUIDs (max 64 chars). */
const SAFE_RESOURCE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Control characters (ASCII 0x00–0x1F and 0x7F): global for replace, non-global for stateless test. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u001f\u007f]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_TEST_RE = /[\u0000-\u001f\u007f]/;

/** Encoded traversal/separator patterns forbidden in storage paths. */
const ENCODED_TRAVERSAL_RE = /%2e|%2f|%5c|%00/i;

export interface UserRoleRow {
  user_id?: unknown;
  role?: unknown;
}

export interface UserRolesQueryResult {
  data: UserRoleRow[] | null;
  error: { message?: string } | null;
}

/** Narrow structural interface for querying `public.user_roles` via service role. */
export interface UserRolesReadClient {
  from(table: "user_roles"): {
    select(columns: string): {
      eq(
        column: "user_id",
        value: string,
      ): {
        limit(count: number): Promise<UserRolesQueryResult>;
      };
      neq(
        column: "role",
        value: "user",
      ): {
        limit(count: number): Promise<UserRolesQueryResult>;
      };
    };
  };
}

export interface PrivilegedRecipientsResult {
  ok: boolean;
  userIds: string[];
}

export function isPrivilegedRole(role: unknown): role is "owner" | "admin" {
  return typeof role === "string" && PRIVILEGED_ROLES.has(role);
}

/**
 * Strictly extracts a single non-empty Bearer token from an Authorization header.
 * Rejects missing headers, non-Bearer schemes, empty values, and multi-token headers.
 */
export function extractStrictBearerToken(
  headerValue: string | null,
): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

/**
 * Returns `true` when `token` matches the configured public `SUPABASE_ANON_KEY`
 * in constant time. The public anon key must never authenticate as a user.
 */
export function isPublicAnonKeyToken(
  token: string,
  anonKey?: string,
): boolean {
  const normalizedAnon = (anonKey ?? "").trim();
  return (
    normalizedAnon.length > 0 &&
    token.length > 0 &&
    timingSafeEqual(token, normalizedAnon)
  );
}

/** Validates a safe opaque identifier (UUID or alphanumeric/hyphen/underscore). */
export function isSafeResourceId(
  value: unknown,
  maxLen = 64,
): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > maxLen) return false;
  return SAFE_RESOURCE_ID_RE.test(value);
}

/**
 * Strips control characters, collapses repeated whitespace, trims, and bounds
 * display strings before storing them in notification titles or metadata.
 */
export function sanitizeBoundedText(
  value: string,
  maxLen: number,
): string {
  return value
    .replace(CONTROL_CHAR_GLOBAL_RE, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen)
    .trim();
}

/**
 * Validates that a persisted backup storage path is strictly scoped beneath
 * `${ownerUserId}/` and contains no path traversal or separator tricks.
 */
export function isSafeBackupStoragePath(
  storagePath: unknown,
  ownerUserId: string,
): storagePath is string {
  if (typeof storagePath !== "string" || !isSafeUserId(ownerUserId)) {
    return false;
  }
  if (
    storagePath.length <= ownerUserId.length + 1 ||
    storagePath.length > 512
  ) {
    return false;
  }
  if (
    storagePath.startsWith("/") ||
    storagePath.includes("\\") ||
    storagePath.includes("?") ||
    storagePath.includes("#") ||
    CONTROL_CHAR_TEST_RE.test(storagePath) ||
    ENCODED_TRAVERSAL_RE.test(storagePath)
  ) {
    return false;
  }
  const expectedPrefix = `${ownerUserId}/`;
  if (!storagePath.startsWith(expectedPrefix)) {
    return false;
  }
  const segments = storagePath.split("/");
  if (segments.length < 2 || segments[0] !== ownerUserId) {
    return false;
  }
  for (const segment of segments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      return false;
    }
  }
  return true;
}

/**
 * Evaluates a `public.user_roles` result set for a single user and returns
 * `true` only when at least one row holds `"owner"` or `"admin"`.
 */
export function hasPrivilegedRoleRow(rows: unknown): boolean {
  if (!Array.isArray(rows)) return false;
  return rows.some(
    (row) =>
      row !== null &&
      typeof row === "object" &&
      isPrivilegedRole((row as UserRoleRow).role),
  );
}

/**
 * Extracts a deduplicated list of safe `user_id` strings whose `role` is
 * strictly `"owner"` or `"admin"`.
 */
export function extractPrivilegedRecipientIds(rows: unknown): string[] {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const candidate = row as UserRoleRow;
    if (!isPrivilegedRole(candidate.role)) continue;
    if (!isSafeUserId(candidate.user_id)) continue;
    seen.add(candidate.user_id);
  }
  return [...seen];
}

/**
 * Authoritative server-side check: verifies whether `userId` holds `"owner"`
 * or `"admin"` in `public.user_roles`.
 *
 * Pre-Stage A safe (zero `"owner"` SQL enum casts) and fail-closed on errors.
 */
export async function queryUserIsAdminOrOwner(
  admin: UserRolesReadClient,
  userId: string,
): Promise<boolean> {
  if (!isSafeUserId(userId)) return false;
  try {
    const { data, error } = await admin
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .limit(20);
    if (error) return false;
    return hasPrivilegedRoleRow(data);
  } catch {
    return false;
  }
}

/**
 * Authoritative server-side recipient lookup: fetches all verified `"owner"`
 * and `"admin"` user IDs from `public.user_roles` (deduplicated).
 *
 * Excludes baseline `"user"` rows in SQL (`.neq("role", "user")`, valid both
 * pre- and post-Stage A) and filters strictly to `PRIVILEGED_ROLES` in
 * TypeScript so zero Postgres `22P02` enum errors occur before Stage A runs.
 */
export async function queryPrivilegedRecipientIds(
  admin: UserRolesReadClient,
): Promise<PrivilegedRecipientsResult> {
  try {
    const { data, error } = await admin
      .from("user_roles")
      .select("user_id, role")
      .neq("role", "user")
      .limit(1000);
    if (error) {
      return { ok: false, userIds: [] };
    }
    return {
      ok: true,
      userIds: extractPrivilegedRecipientIds(data),
    };
  } catch {
    return { ok: false, userIds: [] };
  }
}
