import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authApi } from './auth.api';
import { apiClient } from './client';
import { supabase } from '@/integrations/supabase/client';
import { testSession } from '@/test/authFixtures';
vi.mock('./client', () => ({ apiClient: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { signInWithPassword: vi.fn(), signUp: vi.fn(), signOut: vi.fn() } } }));
beforeEach(() => vi.clearAllMocks());
describe('auth entrypoints', () => {
  it('normal login establishes the same renewable session as admin login', async () => {
    const session = testSession();
    vi.mocked(supabase.auth.signInWithPassword).mockResolvedValue({ data: { user: session.user, session }, error: null });
    const result = await authApi.login({ email: 'user@example.test', password: 'test-password' });
    expect(result.session?.access_token).toBe('test-access-token');
    expect(supabase.auth.signInWithPassword).toHaveBeenCalledOnce();
    expect(apiClient).not.toHaveBeenCalled();
  });
  it('signup preserves email confirmation and does not claim a role', async () => {
    vi.mocked(supabase.auth.signUp).mockResolvedValue({ data: { user: null, session: null }, error: null });
    const result = await authApi.register({ email: 'user@example.test', password: 'test-password', displayName: 'Test', preferredLanguage: 'en' });
    expect(result.session).toBeNull();
    expect(supabase.auth.signUp).toHaveBeenCalledWith({ email: 'user@example.test', password: 'test-password', options: { emailRedirectTo: `${window.location.origin}/auth`, data: { display_name: 'Test', preferred_language: 'en' } } });
  });
  it('ends the browser session even if clearing the old cookie fails', async () => {
    vi.mocked(apiClient).mockRejectedValue(new Error('Unavailable'));
    vi.mocked(supabase.auth.signOut).mockResolvedValue({ error: null });
    await authApi.signOut();
    expect(supabase.auth.signOut).toHaveBeenCalledOnce();
    expect(apiClient).toHaveBeenCalledWith('/auth/logout', { method: 'POST', credentials: 'include' });
  });
});
