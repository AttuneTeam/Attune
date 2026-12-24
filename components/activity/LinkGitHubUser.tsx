"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";

/** Says which team member a GitHub user is, so their activity is counted. */
export function LinkGitHubUser({
  login,
  managerId,
  members,
}: {
  login: string;
  managerId: string;
  members: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);

  async function link(memberId: string) {
    setSaving(true);
    const { error } = await createClient()
      .from("team_member_integrations")
      .insert({ member_id: memberId, manager_id: managerId, provider: "github", handle: login });
    setSaving(false);
    if (error) {
      toast.error("Could not link them. Please try again.");
      return;
    }
    toast.success(`Linked @${login}`);
    router.refresh();
  }

  return (
    <select
      aria-label={`Link @${login} to a team member`}
      className="h-8 rounded-md bg-background px-2 text-xs"
      value=""
      disabled={saving}
      onChange={(e) => void link(e.target.value)}
    >
      <option value="" disabled>
        {saving ? "Linking…" : "Link to…"}
      </option>
      {members.map((member) => (
        <option key={member.id} value={member.id}>
          {member.name}
        </option>
      ))}
    </select>
  );
}
