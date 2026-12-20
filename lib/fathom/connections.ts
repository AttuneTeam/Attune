import { randomUUID } from "node:crypto";
import { errorLabel } from "@/lib/errors";
import { createWebhook, deleteWebhook, FathomApiError } from "./client";
import type { ServerContext } from "./context";
import { decryptText, encryptText } from "./encryption";
import type { IngestContext } from "./ingest";
import { refreshRecentMeetings } from "./sync";

/** One user's link to their own Fathom account. Server only: holds credentials. */
export type FathomConnection = {
  /** Also the last part of this user's webhook address. */
  id: string;
  managerId: string;
  calendarEmail: string;
  apiKey: string;
  webhookSecret: string;
  fathomWebhookId: string;
};

type ConnectionRow = {
  id: string;
  manager_id: string;
  calendar_email: string;
  api_key_encrypted: string;
  webhook_secret_encrypted: string;
  fathom_webhook_id: string;
};

const UNIQUE_VIOLATION = "23505";

const isStatus = (error: unknown, ...statuses: number[]) =>
  error instanceof FathomApiError && statuses.includes(error.statusCode);

function fromRow(row: ConnectionRow, key: Buffer): FathomConnection {
  return {
    id: row.id,
    managerId: row.manager_id,
    calendarEmail: row.calendar_email,
    apiKey: decryptText(row.api_key_encrypted, key),
    webhookSecret: decryptText(row.webhook_secret_encrypted, key),
    fathomWebhookId: row.fathom_webhook_id,
  };
}

export async function loadConnection(
  { supabase, encryptionKey }: ServerContext,
  by: { id: string } | { managerId: string },
): Promise<FathomConnection | null> {
  const [column, value] = "id" in by ? ["id", by.id] : ["manager_id", by.managerId];
  const { data, error } = await supabase
    .from("fathom_connections")
    .select("*")
    .eq(column, value)
    .maybeSingle();
  if (error) throw new Error(`Could not load the Fathom connection (${error.code})`);
  return data && fromRow(data, encryptionKey);
}

/** Everything ingestion does for this connection is limited to its own user. */
export function ingestContextFor(
  server: ServerContext,
  connection: FathomConnection,
): IngestContext {
  return {
    ...server,
    managerId: connection.managerId,
    ownerEmail: connection.calendarEmail,
  };
}

export async function connectFathom(
  server: ServerContext,
  input: { managerId: string; apiKey: string; calendarEmail: string; appUrl: string },
): Promise<"connected" | "already_connected" | "invalid_key"> {
  const { managerId, apiKey, calendarEmail, appUrl } = input;
  if (await loadConnection(server, { managerId })) return "already_connected";

  const id = randomUUID();
  const destinationUrl = new URL(`/api/webhooks/fathom/${id}`, appUrl).href;
  let webhook: { id: string; secret: string };
  try {
    // Doubles as the check that the key works.
    webhook = await createWebhook({ apiKey, destinationUrl });
  } catch (error) {
    if (isStatus(error, 401, 403)) return "invalid_key";
    throw error;
  }

  const encrypt = (value: string) => encryptText(value, server.encryptionKey);
  const { error } = await server.supabase.from("fathom_connections").insert({
    id,
    manager_id: managerId,
    calendar_email: calendarEmail,
    api_key_encrypted: encrypt(apiKey),
    webhook_secret_encrypted: encrypt(webhook.secret),
    fathom_webhook_id: webhook.id,
  });
  if (!error) return "connected";

  // Its secret was not saved, so nothing it sends could ever be accepted.
  await deleteWebhook({ apiKey, webhookId: webhook.id }).catch((e: unknown) =>
    console.error("Could not remove an unused Fathom webhook:", errorLabel(e)),
  );
  if (error.code === UNIQUE_VIOLATION) return "already_connected";
  throw new Error(`Could not save the Fathom connection (${error.code})`);
}

/**
 * Throws, leaving the connection in place, if Fathom cannot be told to stop.
 * Otherwise it would go on sending us private recordings.
 */
export async function disconnectFathom(server: ServerContext, managerId: string): Promise<void> {
  const connection = await loadConnection(server, { managerId });
  if (!connection) return;
  try {
    await deleteWebhook({ apiKey: connection.apiKey, webhookId: connection.fathomWebhookId });
  } catch (error) {
    // The key was revoked or the webhook is already gone: nothing left to stop.
    if (!isStatus(error, 401, 403, 404)) throw error;
  }
  const { error } = await server.supabase
    .from("fathom_connections")
    .delete()
    .eq("id", connection.id);
  if (error) throw new Error(`Could not delete the Fathom connection (${error.code})`);
}

export async function refreshAllConnections(
  server: ServerContext,
  {
    log = console.log,
    outOfTime = () => false,
  }: { log?: (line: string) => void; outOfTime?: () => boolean } = {},
): Promise<{ users: number; failed: number }> {
  const { data, error } = await server.supabase
    .from("fathom_connections")
    .select("*")
    // Whoever has waited longest goes first, so a run that is cut short does
    // not leave out the same people every night.
    .order("last_refreshed_at", { ascending: true, nullsFirst: true });
  if (error) throw new Error(`Could not list Fathom connections (${error.code})`);

  const result = { users: 0, failed: 0 };
  for (const row of data as ConnectionRow[]) {
    if (outOfTime()) break;
    result.users++;
    try {
      await server.supabase
        .from("fathom_connections")
        .update({ last_refreshed_at: new Date().toISOString() })
        .eq("id", row.id);
      const connection = fromRow(row, server.encryptionKey);
      const counts = await refreshRecentMeetings(ingestContextFor(server, connection), {
        apiKey: connection.apiKey,
        log,
        outOfTime,
      });
      if (counts.failed > 0) result.failed++;
    } catch (e) {
      result.failed++;
      log(`Fathom connection ${row.id}: refresh failed, ${errorLabel(e)}`);
    }
  }
  return result;
}
