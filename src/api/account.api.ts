import { apiClient } from './client';

export interface BackendPlan {
  id: string;
  name: Record<string, string>;
  slug: string;
  description: Record<string, string>;
  price_usd: number;
  price_egp: number;
  is_featured: boolean;
  features: string[];
  limits: Record<string, number | null>;
}

export interface UsageSummaryResponse {
  storiesCreated: number;
  illustrationsGenerated: number;
  pdfExports: number;
}

/** Account requests share the canonical API origin and refreshed caller session. */
export const accountApi = {
  getPlans: () => apiClient<BackendPlan[]>('/subscriptions/plans'),
  getCredits: () => apiClient<{ balance: number }>('/users/me/credits'),
  getUsage: () => apiClient<UsageSummaryResponse>('/users/me/usage'),
  createCheckout: (planId: string) => apiClient<{ checkoutUrl: string }>('/billing/checkout', {
    method: 'POST',
    body: JSON.stringify({ planId }),
  }),
};