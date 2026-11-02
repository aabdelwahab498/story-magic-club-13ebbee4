// src/lib/env.ts
// Centralised validation of required Vite environment variables.
//
// The publish build does not always receive the git-ignored `.env` file, so we
// fall back to the project's public connection values. These are safe to ship:
// the anon key is a publishable client key that appears in every bundle anyway.

const FALLBACK_SUPABASE_URL = "https://obafpnloxexvyiodpsxz.supabase.co";
const FALLBACK_SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9iYWZwbmxveGV4dnlpb2Rwc3h6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzk4NzAyMTcsImV4cCI6MjA5NTQ0NjIxN30.YYsgYgpbYrNjvK37nZfxwruifT_66xMYUhT93yjOj3w";

interface FrontendEnv {
  supabaseUrl: string;
  supabaseKey: string;
}

function requiredString(value: unknown, name: string, fallback: string): string {
  if (typeof value === "string" && value.trim().length > 0) return value;
  if (fallback.trim().length > 0) return fallback;
  throw new Error(`Missing required environment variable: ${name}`);
}

export const env: FrontendEnv = {
  supabaseUrl: requiredString(import.meta.env.VITE_SUPABASE_URL, "VITE_SUPABASE_URL", FALLBACK_SUPABASE_URL),
  supabaseKey: requiredString(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, "VITE_SUPABASE_PUBLISHABLE_KEY", FALLBACK_SUPABASE_ANON_KEY),
} as const;
