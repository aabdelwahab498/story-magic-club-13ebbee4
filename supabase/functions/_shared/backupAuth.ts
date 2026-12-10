/**
 * Shared authentication & authorization helpers for backup Edge Functions
 * (`run-user-backups`, `cleanup-old-backups`).
 *
 * Pure Web-Standard TypeScript (no Deno-only globals or URL imports) so the
 * exact same authorization logic runs in Supabase Edge Functions (Deno) and
 * in Vitest security tests (Node/jsdom).
 *
 * Security invariants:
 *   - Every request (other than CORS OPTIONS preflight) must authenticate.
 *   - Missing or malformed Authorization headers are NEVER treated as authorized.
 *   - Public keys (SUPABASE_ANON_KEY) are NEVER accepted as scheduler credentials.
 *   - Scheduler secrets are verified using constant-time comparison and NEVER logged.
 *   - User identity is always resolved via Supabase Auth; never trusted from body.
 *   - Admin privileges are always verified server-side against `public.user_roles`
 *     (`owner` or `admin`; deprecated `super_admin` is excluded) and client-supplied
 *     roles are ignored.
 */

export const BACKUP_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

/** Safe user identifier pattern (UUIDs / alphanumeric IDs; blocks path traversal). */
const SAFE_USER_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** Minimum length for server-side shared secrets to reject blank/trivial misconfigs. */
const MIN_SECRET_LENGTH = 16;

export interface BackupAuthEnv {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  supabaseServiceRoleKey?: string;
  /**
   * Dedicated server-side secret for internal scheduled runs (`BACKUP_CRON_SECRET`).
   * Sent via `X-Cron-Secret` header (compatible with both `verify_jwt = true`
   * when paired with an anon/gateway JWT and `verify_jwt = false`) or via
   * `Authorization: Bearer <BACKUP_CRON_SECRET>` when `verify_jwt = false`.
   */
  backupCronSecret?: string;
  /**
   * Compatibility flag (`BACKUP_ALLOW_SERVICE_ROLE_SCHEDULER`).
   * When not explicitly `"false"`, an exact constant-time match against
   * `SUPABASE_SERVICE_ROLE_KEY` in `Authorization: Bearer <key>` is also
   * accepted for legacy Supabase `pg_cron` jobs. Set to `"false"` in production
   * after migrating cron jobs to `X-Cron-Secret`.
   */
  allowServiceRoleScheduler?: string;
}

export interface BackupAuthVerifier {
  /**
   * Verifies a Supabase Auth access token (using the anon/public auth client,
   * never trusting unverified JWT claims) and returns `{ id }` or `null`.
   */
  verifyUserToken(token: string): Promise<{ id: string } | null>;
  /**
   * Verifies server-side whether `userId` holds an administrative role
   * (`owner` or `admin`) in `public.user_roles`. Must fail closed.
   */
  isUserAdmin(userId: string): Promise<boolean>;
}

export type BackupCaller =
  | { kind: "scheduler"; method: "cron_secret" | "service_role" }
  | { kind: "admin"; userId: string }
  | { kind: "user"; userId: string };

export type AuthResult =
  | { ok: true; caller: BackupCaller }
  | { ok: false; status: 401; error: "unauthorized" | "invalid_scheduler_credentials" };

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BACKUP_CORS_HEADERS,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

export function preflightResponse(): Response {
  return new Response(null, {
    status: 204,
    headers: BACKUP_CORS_HEADERS,
  });
}

export function isSafeUserId(value: unknown): value is string {
  return typeof value === "string" && SAFE_USER_ID_RE.test(value);
}

/**
 * Constant-time string comparison over UTF-8 bytes to prevent timing leaks
 * when comparing scheduler secrets or service-role keys.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ea = enc.encode(a);
  const eb = enc.encode(b);
  let diff = ea.length ^ eb.length;
  const len = Math.max(ea.length, eb.length);
  for (let i = 0; i < len; i++) {
    diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  }
  return diff === 0;
}

function isUsableSecret(secret: string, publicAnonKey: string): boolean {
  if (secret.length < MIN_SECRET_LENGTH) return false;
  if (publicAnonKey.length > 0 && timingSafeEqual(secret, publicAnonKey)) {
    return false;
  }
  return true;
}

function extractBearerToken(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

/**
 * Authenticates an incoming backup Edge Function request.
 *
 * Precedence (fail-closed at every step):
 *   1. If `X-Cron-Secret` header is present:
 *      - Must match configured `BACKUP_CRON_SECRET` in constant time.
 *      - Any mismatch, empty header, or missing server secret immediately fails
 *        with 401 `invalid_scheduler_credentials` (never falls through).
 *      - Compatible with Supabase `verify_jwt = true` when `pg_cron` sends both
 *        `Authorization: Bearer <anon_key>` (gateway pass-through) and
 *        `X-Cron-Secret: <BACKUP_CRON_SECRET>` (function-level auth).
 *   2. Otherwise, require `Authorization: Bearer <token>`:
 *      - Missing/malformed header -> 401 `unauthorized`.
 *      - Public `SUPABASE_ANON_KEY` alone -> 401 `unauthorized`.
 *      - Exact constant-time match with `BACKUP_CRON_SECRET` -> `scheduler`.
 *      - Exact constant-time match with `SUPABASE_SERVICE_ROLE_KEY` (when
 *        `BACKUP_ALLOW_SERVICE_ROLE_SCHEDULER !== "false"`) -> `scheduler`.
 *      - Otherwise verify via Supabase Auth (`verifier.verifyUserToken(token)`).
 *        Invalid/expired token -> 401 `unauthorized`.
 *      - Resolve server-side admin role (`verifier.isUserAdmin(userId)`).
 *        Returns `{ kind: "admin", userId }` or `{ kind: "user", userId }`.
 */
export async function authenticateBackupCaller(
  req: Request,
  env: BackupAuthEnv,
  verifier: BackupAuthVerifier,
): Promise<AuthResult> {
  const anonKey = (env.supabaseAnonKey ?? "").trim();
  const serviceRoleKey = (env.supabaseServiceRoleKey ?? "").trim();
  const cronSecret = (env.backupCronSecret ?? "").trim();
  const allowServiceRole =
    (env.allowServiceRoleScheduler ?? "").trim().toLowerCase() !== "false";

  const cronSecretUsable = isUsableSecret(cronSecret, anonKey);
  const serviceRoleUsable = isUsableSecret(serviceRoleKey, anonKey);

  // 1. Dedicated scheduler secret header (`X-Cron-Secret`).
  const rawCronHeader = req.headers.get("x-cron-secret");
  if (rawCronHeader !== null) {
    const providedCron = rawCronHeader.trim();
    if (
      providedCron.length > 0 &&
      cronSecretUsable &&
      timingSafeEqual(providedCron, cronSecret)
    ) {
      return { ok: true, caller: { kind: "scheduler", method: "cron_secret" } };
    }
    return { ok: false, status: 401, error: "invalid_scheduler_credentials" };
  }

  // 2. Bearer token authentication.
  const token = extractBearerToken(req.headers.get("Authorization"));
  if (!token) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  // Public anon key is NEVER an authorized caller credential on its own.
  if (anonKey.length > 0 && timingSafeEqual(token, anonKey)) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  // Dedicated scheduler secret passed as Bearer token (for `verify_jwt = false`).
  if (cronSecretUsable && timingSafeEqual(token, cronSecret)) {
    return { ok: true, caller: { kind: "scheduler", method: "cron_secret" } };
  }

  // Legacy Supabase pg_cron compatibility: exact service-role key match.
  // Never trusts decoded JWT claims; requires constant-time match against env.
  if (serviceRoleUsable && timingSafeEqual(token, serviceRoleKey)) {
    if (allowServiceRole) {
      return { ok: true, caller: { kind: "scheduler", method: "service_role" } };
    }
    // Fail closed immediately without forwarding the service-role key to Auth.
    return { ok: false, status: 401, error: "invalid_scheduler_credentials" };
  }

  // 3. Verify caller as a real Supabase Auth user.
  let verifiedUser: { id: string } | null = null;
  try {
    verifiedUser = await verifier.verifyUserToken(token);
  } catch {
    verifiedUser = null;
  }

  const userId =
    verifiedUser && typeof verifiedUser.id === "string"
      ? verifiedUser.id.trim()
      : "";
  if (!userId || !isSafeUserId(userId)) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  // 4. Resolve server-side admin/owner role (`owner` / `admin` in `user_roles`).
  let isAdmin = false;
  try {
    isAdmin = (await verifier.isUserAdmin(userId)) === true;
  } catch {
    isAdmin = false;
  }

  return {
    ok: true,
    caller: isAdmin ? { kind: "admin", userId } : { kind: "user", userId },
  };
}
