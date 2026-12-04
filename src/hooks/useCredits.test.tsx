import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCredits } from './useCredits';
import { useAuth } from './useAuth';
import { accountApi } from '@/api/account.api';
import { testSession } from '@/test/authFixtures';
vi.mock('./useAuth', () => ({ useAuth: vi.fn() }));
vi.mock('@/api/account.api', () => ({ accountApi: { getCredits: vi.fn() } }));
function setup() {
 const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
 const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
 return renderHook(useCredits, { wrapper });
}
beforeEach(() => {
 vi.clearAllMocks();
 vi.mocked(useAuth).mockReturnValue({ user: testSession().user } as ReturnType<typeof useAuth>);
});
describe('credits authentication regression', () => {
 it('reads the actual backend balance instead of failing for a missing fabricated token', async () => {
  vi.mocked(accountApi.getCredits).mockResolvedValue({ balance: 17 });
  const { result } = setup();
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(result.current.balance).toBe(17);
  expect(result.current.error).toBeNull();
  expect(accountApi.getCredits).toHaveBeenCalledOnce();
 });
 it('does not request credits when signed out', async () => {
  vi.mocked(useAuth).mockReturnValue({ user: null } as ReturnType<typeof useAuth>);
  const { result } = setup();
  expect(result.current.balance).toBe(0);
  expect(accountApi.getCredits).not.toHaveBeenCalled();
 });
 it('preserves backend errors rather than reporting a successful synthetic balance', async () => {
  vi.mocked(accountApi.getCredits).mockRejectedValue(new Error('Balance unavailable'));
  const { result } = setup();
  await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
  expect(result.current.error?.message).toBe('Balance unavailable');
 });
});
