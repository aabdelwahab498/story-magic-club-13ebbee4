// Lifetime of signed batch-bundle (ZIP) download links.
// Short-lived on purpose (Lovable scan: bundle downloadable after the
// subscription ends): refresh-bundle-url re-checks the paid entitlement
// before minting a new link, so access ends within this window.
export const SIGNED_BUNDLE_URL_TTL_SECONDS = 600;
