import { apiClient } from './client';

/**
 * Admin image-provider status contract (Backend Core, NestJS).
 * NOT YET IMPLEMENTED on the backend: while `implemented` is false the
 * frontend makes no network call and shows status "Unknown".
 * Provider credentials stay server-side; this endpoint must only return
 * non-secret metadata to authorized admins.
 */
export const IMAGE_PROVIDER_CONTRACT = {
  implemented: false,
  statusEndpoint: 'GET /admin/ai/image-providers/:provider/status',
} as const;

export type ProviderConnectionStatus = 'connected' | 'not_configured' | 'unhealthy' | 'unknown';

export interface ImageProviderStatus {
  provider: string;
  status: ProviderConnectionStatus;
  model: string | null;
  health: string | null;
  lastSuccessAt: string | null;
}

export async function fetchImageProviderStatus(provider: string): Promise<ImageProviderStatus> {
  if (!IMAGE_PROVIDER_CONTRACT.implemented) {
    throw new Error('image_provider_status_not_implemented');
  }
  return apiClient<ImageProviderStatus>(`/admin/ai/image-providers/${encodeURIComponent(provider)}/status`);
}
