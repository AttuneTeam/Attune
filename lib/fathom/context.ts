import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/service";
import { parseEncryptionKey } from "./encryption";
import { normaliseEmail } from "./matching";

const USERS_PER_PAGE = 1000;

/** What Fathom code needs before it knows which user it is working for. */
export type ServerContext = { supabase: SupabaseClient; encryptionKey: Buffer };

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function getServerContext(): ServerContext {
  return {
    supabase: createServiceClient(
      requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
      requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
    ),
    encryptionKey: parseEncryptionKey(requireEnv("FATHOM_ENCRYPTION_KEY")),
  };
}

export async function findUserId(supabase: SupabaseClient, email: string): Promise<string> {
  const wanted = normaliseEmail(email);
  for (let page = 1; ; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: USERS_PER_PAGE });
    if (error) throw new Error("Could not look up the account");
    const match = data.users.find((user) => normaliseEmail(user.email ?? null) === wanted);
    if (match) return match.id;
    if (data.users.length < USERS_PER_PAGE) throw new Error("No Attune account uses that email");
  }
}
