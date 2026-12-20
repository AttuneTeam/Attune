import { createClient } from "@supabase/supabase-js";

/**
 * Bypasses RLS. Only for server code with no user session (the Fathom webhook,
 * cron and scripts), which must scope every query to its manager itself.
 * Anything serving a signed-in user belongs on `./server`.
 */
export function createServiceClient(url: string, serviceRoleKey: string) {
  return createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
