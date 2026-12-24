"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, Lock } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

const CONNECT = "/api/integrations/github/connect";
const INSTALL = `${CONNECT}?install=1`;

export type GitHubStatus = {
  configured: boolean;
  isOwner: boolean;
  followed: number;
  maxRepos: number;
  /** Set when GitHub has just sent the browser back here. */
  result: string | null;
};

type Repo = { repoId: number; fullName: string; accountLogin: string; private: boolean };
type RepoList = {
  hasInstallation: boolean;
  repos: Repo[];
  selected: number[];
  isSuggestion: boolean;
};

async function readError(response: Response) {
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? "Something went wrong";
}

export function GitHubIntegration({ status }: { status: GitHubStatus }) {
  const { configured, isOwner, followed, maxRepos, result } = status;
  const router = useRouter();
  const [open, setOpen] = useState(result === "choose");
  const [disconnecting, setDisconnecting] = useState(false);

  // Drop ?github= so that a reload does not repeat the message or the dialog.
  useEffect(() => {
    if (!result) return;
    if (result === "error") toast.error("Could not connect GitHub. Please try again.");
    if (result === "pending") {
      toast.info("Your GitHub organisation's admin needs to approve Attune. Come back once they have.");
    }
    window.history.replaceState(null, "", window.location.pathname);
  }, [result]);

  async function disconnect() {
    setDisconnecting(true);
    try {
      const response = await fetch("/api/integrations/github", { method: "DELETE" });
      if (!response.ok) throw new Error(await readError(response));
      toast.success("GitHub disconnected. You can also uninstall Attune in your GitHub settings.");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Something went wrong");
    } finally {
      setDisconnecting(false);
    }
  }

  const description = !configured
    ? "Not set up on this server yet"
    : followed > 0
      ? `Following ${followed} repo${followed === 1 ? "" : "s"} for this organisation`
      : isOwner
        ? "See your team's activity across the repos you choose"
        : "Ask an organisation owner to connect it";

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-1">
      <div className="flex items-center gap-2.5">
        <div className="h-8 w-8 rounded-md bg-muted flex items-center justify-center text-xs font-medium">
          GH
        </div>
        <div>
          <p className="text-sm font-medium">GitHub</p>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {followed > 0 && (
          <Badge variant="secondary" className="gap-1 text-xs">
            <CheckCircle2 className="h-3 w-3 text-primary" />
            Connected
          </Badge>
        )}
        {configured && isOwner && followed > 0 && (
          <>
            <Button
              variant="outline"
              size="sm"
              className="text-xs h-7"
              onClick={() => setOpen(true)}
            >
              Choose repos
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-xs h-7 text-muted-foreground hover:text-destructive"
              onClick={disconnect}
              disabled={disconnecting}
            >
              {disconnecting ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-label="Disconnecting" />
              ) : (
                "Disconnect"
              )}
            </Button>
          </>
        )}
        {configured && isOwner && followed === 0 && (
          <Button
            variant="outline"
            size="sm"
            className="text-xs h-7 gap-1"
            onClick={() => window.location.assign(CONNECT)}
          >
            <CheckCircle2 className="h-3 w-3" />
            Connect
          </Button>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Choose repos to follow</DialogTitle>
            <DialogDescription>
              Everyone in this organisation will see activity from these repos, including private
              ones. Pick up to {maxRepos}.
            </DialogDescription>
          </DialogHeader>
          {open && (
            <RepoPicker
              maxRepos={maxRepos}
              onSaved={() => {
                setOpen(false);
                router.refresh();
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function RepoPicker({ maxRepos, onSaved }: { maxRepos: number; onSaved: () => void }) {
  const [list, setList] = useState<RepoList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/integrations/github/repos");
      // The GitHub sign-in has lapsed. GitHub normally sends the browser
      // straight back, without asking anything.
      if (response.status === 428) return window.location.assign(CONNECT);
      if (!response.ok) return setError(await readError(response));
      const data = (await response.json()) as RepoList;
      setList(data);
      setSelected(new Set(data.selected));
    } catch {
      setError("Could not reach Attune. Check your connection and try again.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => {
    const term = search.trim().toLowerCase();
    const byAccount = new Map<string, Repo[]>();
    for (const repo of list?.repos ?? []) {
      if (!repo.fullName.toLowerCase().includes(term)) continue;
      byAccount.set(repo.accountLogin, [...(byAccount.get(repo.accountLogin) ?? []), repo]);
    }
    return [...byAccount]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([account, repos]) => ({
        account,
        repos: repos.sort((a, b) => a.fullName.localeCompare(b.fullName)),
      }));
  }, [list, search]);

  function toggle(id: number) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async function save() {
    setSaving(true);
    try {
      const response = await fetch("/api/integrations/github/repos", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoIds: [...selected] }),
      });
      if (response.status === 428) return window.location.assign(CONNECT);
      if (!response.ok) throw new Error(await readError(response));
      toast.success(selected.size > 0 ? "Repos saved" : "No longer following any repos");
      onSaved();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setSaving(false);
    }
  }

  if (error) {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setError(null);
            void load();
          }}
        >
          Try again
        </Button>
      </div>
    );
  }
  if (!list) {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading your repos…
      </p>
    );
  }
  if (!list.hasInstallation && list.repos.length === 0) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Next, install Attune on the GitHub account that owns your repos. It gets read-only access,
          and you choose which repos it can see.
        </p>
        <Button onClick={() => window.location.assign(INSTALL)}>Install on GitHub</Button>
      </div>
    );
  }

  const full = selected.size >= maxRepos;
  return (
    <>
      <Input
        type="search"
        aria-label="Search repos"
        placeholder="Search repos"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {list.isSuggestion && (
        <p className="text-xs text-muted-foreground">
          We ticked the repos that match your team&apos;s old filters. Check them before you save.
        </p>
      )}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
        {groups.length === 0 && (
          <p className="text-sm text-muted-foreground">No repos match.</p>
        )}
        {groups.map(({ account, repos }) => (
          <fieldset key={account}>
            <legend className="mb-1 text-xs font-medium text-muted-foreground">{account}</legend>
            {repos.map((repo) => {
              const checked = selected.has(repo.repoId);
              return (
                <label
                  key={repo.repoId}
                  className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-accent has-disabled:cursor-not-allowed has-disabled:opacity-50"
                >
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-primary"
                    checked={checked}
                    disabled={!checked && full}
                    onChange={() => toggle(repo.repoId)}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {repo.fullName.split("/").slice(1).join("/")}
                  </span>
                  {repo.private && (
                    <Lock className="h-3 w-3 text-muted-foreground" aria-label="Private" />
                  )}
                </label>
              );
            })}
          </fieldset>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Missing a repo?{" "}
        <a href={INSTALL} className="underline underline-offset-2 hover:text-foreground">
          Add an account or change access on GitHub
        </a>
      </p>
      <DialogFooter className="items-center">
        <span className="text-xs text-muted-foreground sm:mr-auto" aria-live="polite">
          {selected.size} of {maxRepos} selected
        </span>
        <Button onClick={save} disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}
