import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import MockAdapter from 'axios-mock-adapter';
import { apiClient, axiosInstance } from './client';
import { ApiError } from './errors';
import { supabase } from '@/integrations/supabase/client';
import { testSession } from '@/test/authFixtures';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: vi.fn() } },
}));

describe('API Client & Interceptors', () => {
  let mock: MockAdapter;

  beforeEach(() => {
    vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: null }, error: null });
    mock = new MockAdapter(axiosInstance);
  });

  afterEach(() => {
    mock.restore();
  });

  it('should successfully execute a basic GET request', async () => {
    const mockData = { test: 'value' };
    mock.onGet('/test-endpoint').reply(200, mockData);

    const response = await apiClient<typeof mockData>('/test-endpoint');
    expect(response).toEqual(mockData);
  });

  it('attaches the current renewable caller token and not a stale supplied token', async () => {
    vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: testSession() }, error: null });
    mock.onGet('/auth/me').reply(config => {
      expect(config.headers?.Authorization).toBe('Bearer test-access-token');
      expect(config.withCredentials).toBe(false);
      return [200, { id: 'user-a' }];
    });
    await apiClient('/auth/me', { headers: { Authorization: 'Bearer stale-token' } });
    vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: testSession('user-a', 'refreshed-token') }, error: null });
    mock.onGet('/users/me/credits').reply(config => {
      expect(config.headers?.Authorization).toBe('Bearer refreshed-token');
      return [200, { balance: 17 }];
    });
    expect(await apiClient('/users/me/credits')).toEqual({ balance: 17 });
  });

  it('does not send a previous caller token or cookie when signed out', async () => {
    mock.onGet('/auth/me').reply(config => {
      expect(config.headers?.Authorization).toBeUndefined();
      expect(config.withCredentials).toBe(false);
      return [401];
    });
    await expect(apiClient('/auth/me', { headers: { Authorization: 'Bearer previous-user' } })).rejects.toMatchObject({ status: 401 });
  });

  it('rejects an external origin before transmitting the caller token', async () => {
    vi.mocked(supabase.auth.getSession).mockResolvedValue({ data: { session: testSession() }, error: null });
    await expect(apiClient('https://other.example.test/collect')).rejects.toThrow('configured backend origin');
    expect(mock.history.get).toHaveLength(0);
  });

  it('does not retry a failed checkout POST', async () => {
    mock.onPost('/billing/checkout').reply(503);
    await expect(apiClient('/billing/checkout', { method: 'POST', body: JSON.stringify({ planId: 'paid-plan-id' }) })).rejects.toMatchObject({ status: 503 });
    expect(mock.history.post).toHaveLength(1);
  });

  it('rejects a successful HTML fallback instead of treating it as API data', async () => {
    mock.onGet('/auth/me').reply(200, '<!DOCTYPE html><html><body></body></html>');

    await expect(apiClient('/auth/me')).rejects.toThrow('web page instead of data');
  });

  it('should map 401 errors using errorMapper', async () => {
    mock.onGet('/secure-endpoint').reply(401, { message: 'Raw backend error' });

    await expect(apiClient('/secure-endpoint')).rejects.toThrowError(ApiError);
    await expect(apiClient('/secure-endpoint')).rejects.toMatchObject({
      status: 401,
      message: 'Raw backend error' // The mapper prefers the backend's explicit message if provided
    });
  });

  it('should fallback to default Unauthorized message if 401 response has no message', async () => {
    mock.onGet('/secure-endpoint').reply(401);

    await expect(apiClient('/secure-endpoint')).rejects.toMatchObject({
      status: 401,
      message: 'Unauthorized. Please log in again.'
    });
  });

  it('should handle Network Errors (no response)', async () => {
    mock.onGet('/network-error').networkError();

    await expect(apiClient('/network-error')).rejects.toMatchObject({
      status: 500,
      message: 'Network error. Please check your connection.'
    });
  });

  it('should handle Timeout Errors', async () => {
    mock.onGet('/timeout').timeout();

    await expect(apiClient('/timeout')).rejects.toMatchObject({
      status: 500,
      message: 'Request timed out. Please try again.'
    });
  });
});
