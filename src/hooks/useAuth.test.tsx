import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthProvider, useAuth } from './useAuth';
import { authApi, type MeResponse } from '@/api/auth.api';
import { supabase } from '@/integrations/supabase/client';
import { testSession, testMe } from '@/test/authFixtures';

const callbacks = vi.hoisted(() => ({ callback: undefined as undefined | ((event: AuthChangeEvent, session: Session | null) => void), unsubscribe: vi.fn() }));
vi.mock('@/api/auth.api', () => ({ authApi: { getMe: vi.fn(), signOut: vi.fn() } }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getSession: vi.fn(), onAuthStateChange: vi.fn() } } }));

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}><AuthProvider>{children}</AuthProvider></QueryClientProvider>;
  return { ...renderHook(() => useAuth(), { wrapper }), client };
}
function emit(event: AuthChangeEvent, session: Session | null) {
  vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session }, error: null });
  act(() => callbacks.callback?.(event, session));
}

beforeEach(() => {
  vi.clearAllMocks();
  callbacks.callback = undefined;
  vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: testSession() }, error: null });
  vi.mocked(supabase.auth.onAuthStateChange).mockImplementation(callback => {
    callbacks.callback = callback;
    return { data: { subscription: { id: 'test', callback, unsubscribe: callbacks.unsubscribe } } };
  });
  vi.mocked(authApi.getMe).mockResolvedValue(testMe());
  vi.mocked(authApi.signOut).mockResolvedValue(undefined);
});

describe('shared renewable authentication', () => {
  it('exposes the real access token and user used by checkout and Cloud/RLS', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.session?.access_token).toBe('test-access-token');
    expect(result.current.user?.id).toBe('user-a');
    expect(result.current.roles).toEqual(['user']);
    expect(result.current.isAdmin).toBe(false);
  });

  it('never creates a session from a cookie identity when the browser is signed out', async () => {
    vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: null }, error: null });
    const { result } = setup();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.session).toBeNull();
    expect(authApi.getMe).not.toHaveBeenCalled();
  });

  it('observes sign-in from the admin or normal auth client without a reload', async () => {
    vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: null }, error: null });
    const { result } = setup();
    await waitFor(() => expect(result.current.loading).toBe(false));
    vi.mocked(authApi.getMe).mockResolvedValue(testMe('user-a', true));
    emit('SIGNED_IN', testSession());
    await waitFor(() => expect(result.current.isAdmin).toBe(true));
    expect(result.current.isStaff).toBe(true);
    expect(result.current.session?.access_token).toBe('test-access-token');
  });

  it('updates the token when the auth client refreshes it', async () => {
    const { result } = setup();
    await waitFor(() => expect(result.current.loading).toBe(false));
    emit('TOKEN_REFRESHED', testSession('user-a', 'renewed-token'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.session?.access_token).toBe('renewed-token');
  });

  it('clears account data and roles on sign-out', async () => {
    const { result, client } = setup();
    await waitFor(() => expect(result.current.loading).toBe(false));
    client.setQueryData(['user-credits', 'user-a'], { balance: 17 });
    await act(() => result.current.signOut());
    expect(result.current.session).toBeNull();
    expect(result.current.roles).toEqual([]);
    expect(client.getQueryData(['user-credits', 'user-a'])).toBeUndefined();
    expect(authApi.signOut).toHaveBeenCalledOnce();
  });

  it('does not inherit admin permissions from metadata or another backend identity', async () => {
    const session = testSession();
    session.user.user_metadata = { role: 'admin' };
    vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session }, error: null });
    vi.mocked(authApi.getMe).mockResolvedValue(testMe('other-user', true));
    const { result } = setup();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.isAdmin).toBe(false);
    expect(result.current.permissions).toEqual([]);
  });

  it('does not restore a late admin response after an account switch', async () => {
    let resolveOld: ((me: MeResponse) => void) | undefined;
    vi.mocked(authApi.getMe).mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    const { result, client } = setup();
    await waitFor(() => expect(authApi.getMe).toHaveBeenCalledOnce());
    client.setQueryData(['user-credits', 'user-a'], { balance: 17 });
    vi.mocked(authApi.getMe).mockResolvedValue(testMe('user-b'));
    emit('SIGNED_IN', testSession('user-b'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => resolveOld?.(testMe('user-a', true)));
    expect(result.current.user?.id).toBe('user-b');
    expect(result.current.roles).toEqual(['user']);
    expect(result.current.isAdmin).toBe(false);
    expect(client.getQueryData(['user-credits', 'user-a'])).toBeUndefined();
  });

  it('retains a valid session but fails closed on a role lookup error', async () => {
    vi.mocked(authApi.getMe).mockRejectedValue(new Error('Unavailable'));
    const { result } = setup();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.session?.access_token).toBe('test-access-token');
    expect(result.current.isAdmin).toBe(false);
    expect(result.current.permissions).toEqual([]);
  });
});
