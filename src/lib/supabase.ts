import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
let client: SupabaseClient | undefined;

export function getSupabaseClient(): SupabaseClient {
  if (!url || !publishableKey) {
    throw new Error('Supabase не налаштовано. Укажіть VITE_SUPABASE_URL і VITE_SUPABASE_PUBLISHABLE_KEY у .env.local.');
  }

  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey)) {
    throw new Error('У VITE_SUPABASE_PUBLISHABLE_KEY має бути публічний ключ Supabase з префіксом sb_publishable_.');
  }

  // An email link confirms the account in Auth. Only a password sign-in or sign-up response may start a new browser session.
  client ??= createClient(url, publishableKey, { auth: { detectSessionInUrl: false } });
  return client;
}
