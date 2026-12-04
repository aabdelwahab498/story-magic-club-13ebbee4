import { apiClient } from './client';
import type { UserContext } from './types';
import { supabase } from '@/integrations/supabase/client';

export interface MeResponse extends UserContext {}

export const authApi = {
  /**
   * Register a new user
   */
  register: async (data: { email: string; password: string; displayName: string; preferredLanguage: string }) => {
    const { data: result, error } = await supabase.auth.signUp({
      email: data.email,
      password: data.password,
      options: {
        emailRedirectTo: `${window.location.origin}/auth`,
        data: { display_name: data.displayName, preferred_language: data.preferredLanguage },
      },
    });
    if (error) throw error;
    return result;
  },

  /**
   * Establish the renewable session used by both Backend Core and Cloud/RLS.
   */
  login: async (data: { email: string; password: string }) => {
    const { data: result, error } = await supabase.auth.signInWithPassword(data);
    if (error) throw error;
    return result;
  },

  /**
   * Fetch current user's identity, primary role, assigned roles, and permissions from backend.
   */
  getMe: () => {
    return apiClient<MeResponse>('/auth/me');
  },

  /**
   * Clear the former backend cookie and always end the renewable browser session.
   */
  signOut: async () => {
    try {
      await apiClient('/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // A backend outage must not keep the browser signed in.
    }
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
  },
};
