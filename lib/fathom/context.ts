import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/service";
import { parseEncryptionKey } from "./encryption";
import type { IngestContext } from "./ingest";
import { normaliseEmail } from "./matching";

const USERS_PER_PAGE = 1000;

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export async function findOwnerId(supabase: SupabaseClient, ownerEmail: string): Promise<string> {
  const wanted = normaliseEmail(ownerEmail);
  for (let page = 1; ; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: USERS_PER_PAGE });
    if (error) throw new Error("Could not look up the owner's account");
    const owner = data.users.find((user) => normaliseEmail(user.email ?? null) === wanted);
    if (owner) return owner.id;
    if (data.users.length < USERS_PER_PAGE) {
      throw new Error("No Attune account matches ATTUNE_OWNER_EMAIL");
    }
  }
}

export async function getIngestContext(): Promise<IngestContext> {
  const ownerEmail = requireEnv("ATTUNE_OWNER_EMAIL");
  const encryptionKey = parseEncryptionKey(requireEnv("FATHOM_ENCRYPTION_KEY"));
  const supabase = createServiceClient(
    requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
    requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
  );
  return {
    supabase,
    ownerEmail,
    encryptionKey,
    managerId: await findOwnerId(supabase, ownerEmail),
  };
}
