import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useUpgrade } from './useUpgrade';
import { accountApi } from '@/api/account.api';
import { useAuth } from './useAuth';
import { toast } from 'sonner';
import { testSession } from '@/test/authFixtures';
vi.mock('./useAuth', () => ({ useAuth: vi.fn() }));
vi.mock('@/api/account.api', () => ({ accountApi: { createCheckout: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useAuth).mockReturnValue({ session: testSession() } as ReturnType<typeof useAuth>);
  window.location.hash = '';
});
describe('upgrade authentication regression', () => {
  it('accepts a real signed-in session and reaches the checkout result', async () => {
    vi.mocked(accountApi.createCheckout).mockResolvedValue({ checkoutUrl: '#test-checkout' });
    const { result } = renderHook(useUpgrade);
    await act(() => result.current.startUpgrade('selected-plan-id'));
    expect(accountApi.createCheckout).toHaveBeenCalledWith('selected-plan-id');
    expect(window.location.hash).toBe('#test-checkout');
    expect(toast.error).not.toHaveBeenCalled();
  });
  it('does not create checkout when signed out', async () => {
    vi.mocked(useAuth).mockReturnValue({ session: null } as ReturnType<typeof useAuth>);
    const { result } = renderHook(useUpgrade);
    await act(() => result.current.startUpgrade('selected-plan-id'));
    expect(accountApi.createCheckout).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledOnce();
  });
  it('rejects concurrent submissions without replaying a failed POST', async () => {
    let reject: ((reason: Error) => void) | undefined;
    vi.mocked(accountApi.createCheckout).mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
    const { result } = renderHook(useUpgrade);
    let pending: Promise<void> | undefined;
    act(() => { pending = result.current.startUpgrade('selected-plan-id'); });
    await act(() => result.current.startUpgrade('selected-plan-id'));
    expect(accountApi.createCheckout).toHaveBeenCalledOnce();
    await act(async () => { reject?.(new Error('Checkout unavailable')); await pending; });
    expect(result.current.isUpgrading).toBe(false);
    expect(accountApi.createCheckout).toHaveBeenCalledOnce();
  });
});
