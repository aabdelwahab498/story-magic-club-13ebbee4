import type { Session } from '@supabase/supabase-js';
import type { MeResponse } from '@/api/auth.api';

export function testSession(id = 'user-a', token = 'test-access-token'): Session {
  return {
    access_token: token, refresh_token: 'test-refresh-token', expires_in: 3600,
    token_type: 'bearer',
    user: { id, email: `${id}@example.test`, aud: 'authenticated',
      created_at: '2026-01-01T00:00:00Z', app_metadata: {}, user_metadata: {} },
  };
}

export function testMe(id = 'user-a', admin = false): MeResponse {
  return { id, email: `${id}@example.test`, role: admin ? 'admin' : 'user',
    roles: [admin ? 'admin' : 'user'], permissions: admin ? ['admin.access'] : [], isAuthenticated: true };
}