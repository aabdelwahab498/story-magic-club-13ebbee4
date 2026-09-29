import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Cloud, Lock, Settings2 } from "lucide-react";
import {
  fetchImageProviderStatus,
  IMAGE_PROVIDER_CONTRACT,
  type ProviderConnectionStatus,
} from "@/api/imageProviders.api";

const STATUS_VARIANT: Record<ProviderConnectionStatus, "default" | "secondary" | "destructive" | "outline"> = {
  connected: "default",
  not_configured: "secondary",
  unhealthy: "destructive",
  unknown: "outline",
};

const STATUS_LABEL: Record<ProviderConnectionStatus, string> = {
  connected: "Connected",
  not_configured: "Not Configured",
  unhealthy: "Unhealthy",
  unknown: "Unknown",
};

/** Planned management controls — disabled until Backend Core exposes admin endpoints. */
const FUTURE_CONTROLS = [
  "Enable / disable Cloudflare image generation",
  "Select available image model",
  "View provider health and generation errors",
  "Test image generation",
  "View usage metrics",
  "Configure provider priority and fallback",
];

/**
 * Cloudflare Workers AI provider card (image generation only).
 * Displays strictly backend-reported data; with no backend contract the
 * status stays "Unknown" and no model is shown. Credentials never reach the browser.
 */
export function CloudflareProviderCard() {
  const { data } = useQuery({
    queryKey: ["admin", "image-providers", "cloudflare"],
    queryFn: () => fetchImageProviderStatus("cloudflare"),
    enabled: IMAGE_PROVIDER_CONTRACT.implemented,
    staleTime: 60_000,
  });
  const status: ProviderConnectionStatus = data?.status ?? "unknown";

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start gap-4">
          <div className="h-11 w-11 shrink-0 rounded-lg bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center text-primary-foreground">
            <Cloud className="h-6 w-6" aria-label="Cloudflare" />
          </div>
          <div className="flex-1 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <CardTitle className="text-lg">Cloudflare Workers AI</CardTitle>
              <Badge variant={STATUS_VARIANT[status]}>{STATUS_LABEL[status]}</Badge>
            </div>
            <CardDescription>AI Storybook Illustration Provider</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
          <div className="rounded-lg border bg-muted/30 p-3">
            <dt className="text-xs text-muted-foreground">Configured model</dt>
            <dd className="font-mono text-xs mt-1">{data?.model ?? "Not reported by backend"}</dd>
          </div>
          <div className="rounded-lg border bg-muted/30 p-3">
            <dt className="text-xs text-muted-foreground">Provider health</dt>
            <dd className="mt-1">{data?.health ?? "Not reported by backend"}</dd>
          </div>
          <div className="rounded-lg border bg-muted/30 p-3">
            <dt className="text-xs text-muted-foreground">Last successful generation</dt>
            <dd className="mt-1">
              {data?.lastSuccessAt ? new Date(data.lastSuccessAt).toLocaleString() : "Not reported by backend"}
            </dd>
          </div>
        </dl>

        {!IMAGE_PROVIDER_CONTRACT.implemented && (
          <p className="text-xs text-muted-foreground">
            Backend Core does not yet expose an admin provider-status endpoint
            (<code>{IMAGE_PROVIDER_CONTRACT.statusEndpoint}</code>), so no live status is shown.
          </p>
        )}

        <Separator />

        <div className="space-y-2">
          <p className="text-sm font-medium flex items-center gap-2">
            <Lock className="h-4 w-4 text-muted-foreground" /> Management controls — not yet available
          </p>
          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {FUTURE_CONTROLS.map((c) => (
              <li key={c} className="flex items-center justify-between gap-2 rounded-md border border-dashed p-2 text-xs text-muted-foreground">
                <span>{c}</span>
                <Badge variant="outline" className="text-[10px]">Coming later</Badge>
              </li>
            ))}
          </ul>
        </div>

        <Button variant="outline" disabled title="Requires backend admin endpoints">
          <Settings2 className="h-4 w-4 mr-2" /> Manage Provider
        </Button>
      </CardContent>
    </Card>
  );
}
