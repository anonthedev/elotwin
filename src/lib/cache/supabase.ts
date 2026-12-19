import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Server-only admin client. The secret key bypasses RLS.
// Browser publishable keys are intentionally unused; do not read them here
// or from a client component. Direct Data API access is denied by
// supabase/migrations/002_lock_down_access.sql.

let cachedClient: SupabaseClient | null = null;
let cachedEnvSignature: string | null = null;

function readSupabaseConfig(): { url: string; secretKey: string } | null {
  const url = (
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    ""
  ).trim();
  const secretKey = (
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ""
  ).trim();

  if (!url || !secretKey) {
    return null;
  }
  return { url, secretKey };
}

export function isSupabaseConfigured(): boolean {
  return readSupabaseConfig() !== null;
}

export function getSupabaseAdmin(): SupabaseClient | null {
  const config = readSupabaseConfig();
  if (!config) return null;

  const signature = `${config.url}|${config.secretKey.slice(0, 12)}`;
  if (cachedClient && cachedEnvSignature === signature) {
    return cachedClient;
  }

  cachedClient = createClient(config.url, config.secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  cachedEnvSignature = signature;
  return cachedClient;
}
