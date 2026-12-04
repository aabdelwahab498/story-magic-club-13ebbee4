import axios from 'axios';
import { errorMapper } from './errors';
import { supabase } from '@/integrations/supabase/client';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'https://najmah-api.nextnext-gen.com/api/v2';

// Use the same renewable caller session as Cloud/RLS requests. Ignore stale API cookies.
export const axiosInstance = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: false,
  timeout: 90000, // 90 second timeout for long-running AI generation & retry windows
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request Interceptor
axiosInstance.interceptors.request.use(
  async (config) => {
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    // Never attach the caller credential to a different origin via an absolute URL.
    const target = new URL(config.url || '', `${API_BASE_URL.replace(/\/$/, '')}/`);
    if (target.origin !== new URL(API_BASE_URL).origin) {
      throw new Error('API requests must use the configured backend origin.');
    }
    if (data.session?.access_token) {
      config.headers.set('Authorization', `Bearer ${data.session.access_token}`);
    } else {
      config.headers.delete('Authorization');
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Response Interceptor
axiosInstance.interceptors.response.use(
  (response) => {
    return response;
  },
  (error) => {
    if (axios.isAxiosError(error)) {
      return errorMapper(error);
    }
    return Promise.reject(error);
  }
);

/**
 * Base fetch client wrapper to maintain compatibility with existing
 * apiClient interface, but backed by Axios.
 */
export const apiClient = async <T>(
  endpoint: string,
  options: RequestInit & { timeout?: number } = {}
): Promise<T> => {
  const response = await axiosInstance({
    url: endpoint,
    method: options.method || 'GET',
    // If body is passed as string (fetch style), we use it directly as data.
    // Axios will automatically send the string payload or JSON depending on type.
    data: options.body,
    headers: options.headers as Record<string, string>,
    timeout: options.timeout,
    withCredentials: options.credentials === 'include',
  });
  
  // SPA hosts return index.html with HTTP 200 for unknown API paths. Treat
  // that as a failed request, never as authenticated user or child data.
  if (typeof response.data === 'string' && /^\s*(?:<!doctype html|<html)/i.test(response.data)) {
    throw new Error('The API returned a web page instead of data.');
  }
  return response.data;
};
