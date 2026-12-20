"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2 } from "lucide-react";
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
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

async function send(path: string, init: RequestInit) {
  const response = await fetch(path, init);
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  throw new Error(body?.error ?? "Something went wrong");
}

export function FathomIntegration({
  connectedAs,
  accountEmail,
}: {
  /** The calendar email of the current connection, or null if there is none. */
  connectedAs: string | null;
  accountEmail: string;
}) {
  const router = useRouter();
  const [connected, setConnected] = useState(connectedAs);
  const [open, setOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [calendarEmail, setCalendarEmail] = useState(accountEmail);
  const [pending, setPending] = useState<"connect" | "disconnect" | "import" | null>(null);

  async function run(action: NonNullable<typeof pending>, work: () => Promise<void>) {
    setPending(action);
    try {
      await work();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Something went wrong");
    } finally {
      setPending(null);
    }
  }

  function handleConnect(event: React.FormEvent) {
    event.preventDefault();
    void run("connect", async () => {
      await send("/api/integrations/fathom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey, calendarEmail }),
      });
      setConnected(calendarEmail.trim().toLowerCase());
      setApiKey("");
      setOpen(false);
      toast.success("Fathom connected");
      router.refresh();
    });
  }

  const handleDisconnect = () =>
    run("disconnect", async () => {
      await send("/api/integrations/fathom", { method: "DELETE" });
      setConnected(null);
      toast.success("Fathom disconnected. Imported 1:1s are kept.");
      router.refresh();
    });

  const handleImport = () =>
    run("import", async () => {
      await send("/api/integrations/fathom/import", { method: "POST" });
      toast.success("Import started. Your 1:1s will appear over the next few minutes.");
    });

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-1">
      <div className="flex items-center gap-2.5">
        <div className="h-8 w-8 rounded-md bg-muted flex items-center justify-center text-xs font-medium">
          F
        </div>
        <div>
          <p className="text-sm font-medium">Fathom</p>
          <p className="text-xs text-muted-foreground">
            {connected ? `Adding 1:1s for ${connected}` : "Add recorded 1:1s automatically"}
          </p>
        </div>
      </div>

      {connected ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" className="gap-1 text-xs">
            <CheckCircle2 className="h-3 w-3 text-primary" />
            Connected
          </Badge>
          <Button
            variant="outline"
            size="sm"
            className="text-xs h-7"
            onClick={handleImport}
            disabled={pending !== null}
          >
            {pending === "import" ? "Starting…" : "Import last 30 days"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-xs h-7 text-muted-foreground hover:text-destructive"
            onClick={handleDisconnect}
            disabled={pending !== null}
          >
            {pending === "disconnect" ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-label="Disconnecting" />
            ) : (
              "Disconnect"
            )}
          </Button>
        </div>
      ) : (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger
            render={
              <Button variant="outline" size="sm" className="text-xs h-7 gap-1">
                <CheckCircle2 className="h-3 w-3" />
                Connect
              </Button>
            }
          />
          <DialogContent>
            <form onSubmit={handleConnect} className="space-y-4">
              <DialogHeader>
                <DialogTitle>Connect Fathom</DialogTitle>
                <DialogDescription>
                  Create an API key in Fathom under User Settings, API Access.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-1.5">
                <Label htmlFor="fathom-api-key">API key</Label>
                <Input
                  id="fathom-api-key"
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="fathom-calendar-email">Your Fathom and calendar email</Label>
                <Input
                  id="fathom-calendar-email"
                  type="email"
                  value={calendarEmail}
                  onChange={(e) => setCalendarEmail(e.target.value)}
                  required
                />
                <p className="text-xs text-muted-foreground">
                  Change this if your meeting invites use a different address from your Attune
                  account.
                </p>
              </div>
              <p className="text-xs text-muted-foreground">
                Attune stores every meeting you record, encrypted and readable only by you. For a
                1:1 with one of your team members, it also adds an interaction with Fathom&apos;s
                action items and Attune&apos;s analysis, which others in that organisation can see.
                The summary is analysed by OpenAI. The transcript is not.
              </p>
              <DialogFooter>
                <Button type="submit" disabled={pending !== null}>
                  {pending === "connect" ? "Connecting…" : "Connect"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
