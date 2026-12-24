import { createClient } from "@/lib/supabase/server";

/** Who is asking, and for which organisation. RLS resolves the organisation. */
export async function getGitHubActor() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return null;
  const { data: organizationId } = await supabase.rpc("current_organization_id");
  if (!organizationId) return null;
  const { data: membership } = await supabase
    .from("organization_memberships")
    .select("role")
    .eq("user_id", auth.user.id)
    .eq("organization_id", organizationId)
    .maybeSingle();
  return {
    supabase,
    userId: auth.user.id,
    organizationId: organizationId as string,
    isOwner: membership?.role === "owner",
  };
}

export type GitHubActor = NonNullable<Awaited<ReturnType<typeof getGitHubActor>>>;
