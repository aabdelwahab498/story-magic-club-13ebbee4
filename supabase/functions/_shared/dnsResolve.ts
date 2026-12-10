/**
 * Runtime DNS resolution helper for Deno Edge Functions (Package MEDIA-01).
 *
 * Used by Edge entrypoints to pass a live `resolveDns` implementation into shared
 * pure Web-Standard validators (`_shared/safeImageFetch.ts`, `_shared/byokCore.ts`)
 * without introducing Deno-specific globals into Vitest-tested modules.
 */

interface DenoResolveGlobal {
  resolveDns?: (
    query: string,
    recordType: "A" | "AAAA",
  ) => Promise<string[]>;
}

/**
 * Resolves public IPv4/IPv6 addresses for `hostname` using `Deno.resolveDns`.
 * Throws if DNS resolution is unavailable or both `A` and `AAAA` queries fail
 * so callers fail closed on DNS errors / rebinding attempts.
 */
export async function resolveHostIpsWithDeno(
  hostname: string,
): Promise<string[]> {
  const denoObj = (globalThis as { Deno?: DenoResolveGlobal }).Deno;
  if (!denoObj || typeof denoObj.resolveDns !== "function") {
    throw new Error("dns_resolver_unavailable");
  }

  const ips = new Set<string>();
  const results = await Promise.allSettled([
    denoObj.resolveDns(hostname, "A"),
    denoObj.resolveDns(hostname, "AAAA"),
  ]);

  let anyFulfilled = false;
  for (const res of results) {
    if (res.status === "fulfilled" && Array.isArray(res.value)) {
      anyFulfilled = true;
      for (const ip of res.value) {
        if (typeof ip === "string" && ip.trim().length > 0) {
          ips.add(ip.trim());
        }
      }
    }
  }

  if (!anyFulfilled) {
    throw new Error("dns_lookup_failed");
  }

  return Array.from(ips);
}
