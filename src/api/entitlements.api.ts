// src/api/entitlements.api.ts
// CANONICAL SOURCE: Backend Core `/api/v2/users/me/{subscription,features}`.
// Read-only GETs; the Supabase Bearer token is attached by the central client.
import { axiosInstance } from './client';

export interface BackendSubscription {
  plan: string;
  status: string;
  features: string[];
  limits: Record<string, number>;
}

export type BackendFeatures = Record<string, boolean>;

export const fetchBackendSubscription = async (): Promise<BackendSubscription> => {
  const { data } = await axiosInstance.get<Partial<BackendSubscription>>('/users/me/subscription');
  return {
    plan: String(data?.plan ?? ''),
    status: String(data?.status ?? ''),
    features: Array.isArray(data?.features) ? data!.features.map(String) : [],
    limits: (data?.limits ?? {}) as Record<string, number>,
  };
};

export const fetchBackendFeatures = async (): Promise<BackendFeatures> => {
  const { data } = await axiosInstance.get<BackendFeatures>('/users/me/features');
  return data && typeof data === 'object' ? data : {};
};

/**
 * True when either backend contract grants the entitlement. The live backend
 * currently lists AUDIO_NARRATION in `/subscription.features` but omits it
 * from `/features`, so both are consulted. Returns null when neither responded.
 */
export const hasEntitlement = (
  key: string,
  sub: BackendSubscription | undefined,
  features: BackendFeatures | undefined,
): boolean | null => {
  if (!sub && !features) return null;
  return features?.[key] === true || !!sub?.features.includes(key);
};
