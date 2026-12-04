import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accountApi } from './account.api';
import { apiClient } from './client';
vi.mock('./client', () => ({ apiClient: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
describe('canonical account endpoints', () => {
  it('loads plans from Backend Core rather than a nonexistent Cloud function', async () => {
    await accountApi.getPlans();
    expect(apiClient).toHaveBeenCalledWith('/subscriptions/plans');
  });
  it('loads the caller credits from the shared client', async () => {
    await accountApi.getCredits();
    expect(apiClient).toHaveBeenCalledWith('/users/me/credits');
  });
  it('loads the caller usage from the shared client', async () => {
    await accountApi.getUsage();
    expect(apiClient).toHaveBeenCalledWith('/users/me/usage');
  });
  it('submits only the selected plan once, without client price or user overrides', async () => {
    await accountApi.createCheckout('selected-plan-id');
    expect(apiClient).toHaveBeenCalledOnce();
    expect(apiClient).toHaveBeenCalledWith('/billing/checkout', { method: 'POST', body: JSON.stringify({ planId: 'selected-plan-id' }) });
  });
});
