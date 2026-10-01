// Canonical checkout creation — Backend Core `POST /api/v2/billing/checkout`.
// Base URL and Authorization come from the central client.
import { axiosInstance } from './client';

export interface CheckoutResponse {
  checkoutUrl?: string;
}

export const createCheckout = async (planId: string): Promise<CheckoutResponse> => {
  const { data } = await axiosInstance.post<CheckoutResponse>('/billing/checkout', { planId });
  return data ?? {};
};
