import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
export const supabaseAnonKey =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

const globalForSupabase = globalThis as typeof globalThis & {
  __studysgkSupabaseClient?: SupabaseClient;
};

function getOrCreateSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured) return null;
  if (!globalForSupabase.__studysgkSupabaseClient) {
    globalForSupabase.__studysgkSupabaseClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        storageKey: 'studysgk-auth-token',
      },
    });
  }
  return globalForSupabase.__studysgkSupabaseClient;
}

export const supabase: SupabaseClient | null = getOrCreateSupabaseClient();
