import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Both values are meant to be public: the URL and the publishable key only let a browser ask Supabase
// questions, and the access rules in supabase/schema.sql decide what each person is allowed to read.
const url = import.meta.env.PUBLIC_SUPABASE_URL;
const key = import.meta.env.PUBLIC_SUPABASE_PUBLISHABLE_KEY;

let client: SupabaseClient | null | undefined;

/** The browser's Supabase client, or null when the site has no Supabase settings (see .env.example). */
export function getSupabase(): SupabaseClient | null {
  if (client !== undefined) return client;
  client = url && key ? createClient(url, key, { auth: { flowType: "pkce" } }) : null;
  return client;
}
