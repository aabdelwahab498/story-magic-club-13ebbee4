// SSRF-safe media download for the export pipeline (PDF / ZIP).
//
// Story media URLs (ai_story_history.audio_url, story_media.metadata,
// story_media.url) are writable by the story owner, so they are untrusted.
// Every outbound fetch of such a URL must go through `safeFetchBytes`, which:
//   - allows only https, default port, no credentials, no IP-literal hosts;
//   - allows only allowlisted hosts (Supabase Storage + explicit extras),
//     with Supabase restricted to the public/signed Storage object paths;
//   - resolves the host and rejects private, loopback, link-local, CGNAT,
//     multicast and other non-public addresses;
//   - never follows redirects;
//   - enforces a timeout, a content-type allowlist and a byte cap.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export class SafeFetchError extends Error {
  constructor(
    public readonly code:
      | 'invalid_url'
      | 'scheme_not_allowed'
      | 'credentials_not_allowed'
      | 'port_not_allowed'
      | 'ip_literal_not_allowed'
      | 'host_not_allowed'
      | 'path_not_allowed'
      | 'dns_failed'
      | 'private_address'
      | 'redirect_blocked'
      | 'http_error'
      | 'content_type_not_allowed'
      | 'too_large'
      | 'timeout',
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'SafeFetchError';
  }
}

export interface SafeFetchRule {
  /** Exact, lower-case hostname. */
  host: string;
  /** When set, the URL path must start with one of these prefixes. */
  pathPrefixes?: string[];
}

export interface SafeFetchOptions {
  rules: SafeFetchRule[];
  /** Allowed media types (exact, lower-case, without parameters). */
  allowedContentTypes: string[];
  maxBytes: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  resolveHost?: (host: string) => Promise<string[]>;
}

export interface SafeFetchResult {
  bytes: ArrayBuffer;
  contentType: string;
}

export const IMAGE_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/jpg'];
export const AUDIO_CONTENT_TYPES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/webm',
];
export const PDF_CONTENT_TYPES = ['application/pdf'];

const SUPABASE_STORAGE_PATHS = [
  '/storage/v1/object/public/',
  '/storage/v1/object/sign/',
  '/storage/v1/render/image/public/',
  '/storage/v1/render/image/sign/',
];

/**
 * Builds the allowlist from SUPABASE_URL plus an optional comma-separated list
 * of extra hosts (SAFE_FETCH_ALLOWED_HOSTS). Supabase is limited to Storage
 * object paths; extra hosts have no path restriction.
 */
export function buildSafeFetchRules(
  supabaseUrl: string | undefined | null,
  extraHosts?: string | null,
): SafeFetchRule[] {
  const rules: SafeFetchRule[] = [];
  if (supabaseUrl) {
    try {
      const u = new URL(supabaseUrl);
      if (u.protocol === 'https:') {
        rules.push({
          host: normalizeHost(u.hostname),
          pathPrefixes: SUPABASE_STORAGE_PATHS,
        });
      }
    } catch {
      /* ignore malformed config: no Supabase rule */
    }
  }
  for (const raw of (extraHosts ?? '').split(',')) {
    const host = normalizeHost(raw.trim());
    if (host && isIP(host) === 0) rules.push({ host });
  }
  return rules;
}

function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, '');
}

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? nums
    : null;
}

function isPrivateIpv4(ip: string): boolean {
  const o = parseIpv4(ip);
  if (!o) return true; // unparseable: treat as unsafe
  const [a, b, c] = o;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** Expands an IPv6 literal to eight 16-bit groups, or null if invalid. */
function expandIpv6(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  const zone = addr.indexOf('%');
  if (zone >= 0) addr = addr.slice(0, zone);
  const lastColon = addr.lastIndexOf(':');
  const lastPart = addr.slice(lastColon + 1);
  if (lastPart.includes('.')) {
    // Rewrite a trailing dotted IPv4 (e.g. ::ffff:127.0.0.1) as two hex groups.
    const v4 = parseIpv4(lastPart);
    if (!v4) return null;
    addr =
      addr.slice(0, lastColon + 1) +
      ((v4[0] << 8) | v4[1]).toString(16) +
      ':' +
      ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const toGroups = (s: string) => (s ? s.split(':') : []);
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  const parse = (g: string) =>
    /^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN;
  const headNums = head.map(parse);
  const restNums = rest.map(parse);
  if ([...headNums, ...restNums].some((n) => Number.isNaN(n))) return null;
  const total = headNums.length + restNums.length;
  if (halves.length === 1 && total !== 8) return null;
  if (halves.length === 2 && total > 7) return null;
  const fill: number[] = new Array<number>(8 - total).fill(0);
  return [...headNums, ...(halves.length === 2 ? fill : []), ...restNums];
}

function isPrivateIpv6(ip: string): boolean {
  const g = expandIpv6(ip);
  if (!g) return true;
  const allZero = g.every((x) => x === 0);
  if (allZero) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  // IPv4-mapped (::ffff:a.b.c.d) / IPv4-compatible / NAT64 (64:ff9b::/96)
  const embeddedV4 = () =>
    `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    return isPrivateIpv4(embeddedV4());
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return isPrivateIpv4(embeddedV4());
  }
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  return false;
}

/** True when the address must never be contacted from the server. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return isPrivateIpv4(ip);
  if (kind === 6) return isPrivateIpv6(ip);
  return true;
}

async function defaultResolveHost(host: string): Promise<string[]> {
  const records = await lookup(host, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

/** Validates the URL against the allowlist without any network access. */
export function assertAllowedUrl(rawUrl: string, rules: SafeFetchRule[]): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SafeFetchError('invalid_url');
  }
  if (url.protocol !== 'https:') throw new SafeFetchError('scheme_not_allowed');
  if (url.username || url.password)
    throw new SafeFetchError('credentials_not_allowed');
  if (url.port && url.port !== '443')
    throw new SafeFetchError('port_not_allowed');
  const host = normalizeHost(url.hostname.replace(/^\[|\]$/g, ''));
  if (isIP(host) !== 0) throw new SafeFetchError('ip_literal_not_allowed');
  const rule = rules.find((r) => r.host === host);
  if (!rule) throw new SafeFetchError('host_not_allowed');
  if (
    rule.pathPrefixes &&
    !rule.pathPrefixes.some((p) => url.pathname.startsWith(p))
  ) {
    throw new SafeFetchError('path_not_allowed');
  }
  if (url.pathname.split('/').some((seg) => seg === '..' || seg === '.')) {
    throw new SafeFetchError('path_not_allowed');
  }
  return url;
}

export async function safeFetchBytes(
  rawUrl: string,
  opts: SafeFetchOptions,
): Promise<SafeFetchResult> {
  const url = assertAllowedUrl(rawUrl, opts.rules);
  const resolveHost = opts.resolveHost ?? defaultResolveHost;
  const fetchImpl = opts.fetchImpl ?? fetch;

  let addresses: string[];
  try {
    addresses = await resolveHost(url.hostname);
  } catch {
    throw new SafeFetchError('dns_failed');
  }
  if (addresses.length === 0) throw new SafeFetchError('dns_failed');
  if (addresses.some((a) => isPrivateAddress(a))) {
    throw new SafeFetchError('private_address');
  }

  let res: Response;
  try {
    res = await fetchImpl(url.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (name === 'TimeoutError' || name === 'AbortError')
      throw new SafeFetchError('timeout');
    throw new SafeFetchError('http_error', (e as Error)?.message);
  }

  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => undefined);
    throw new SafeFetchError('redirect_blocked');
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new SafeFetchError('http_error', `HTTP ${res.status}`);
  }

  const contentType = (res.headers.get('content-type') ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (!opts.allowedContentTypes.includes(contentType)) {
    await res.body?.cancel().catch(() => undefined);
    throw new SafeFetchError(
      'content_type_not_allowed',
      contentType || '(none)',
    );
  }

  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > opts.maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new SafeFetchError('too_large');
  }

  if (!res.body) {
    const buf = await res.arrayBuffer();
    if (buf.byteLength > opts.maxBytes) throw new SafeFetchError('too_large');
    return { bytes: buf, contentType };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > opts.maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new SafeFetchError('too_large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return { bytes: out.buffer, contentType };
}
