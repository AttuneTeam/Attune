-- Fathom: each user's own connection, and the meetings it brings in.

-- One connection per user, like Google Calendar, made with their own API key.
-- The id is also the address of their webhook (/api/webhooks/fathom/<id>),
-- because a Fathom delivery does not say whose account it came from.
CREATE TABLE fathom_connections (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  manager_id               uuid NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  -- Who to leave out when deciding whether a meeting was a 1:1.
  calendar_email           text NOT NULL,
  api_key_encrypted        text NOT NULL,
  webhook_secret_encrypted text NOT NULL,
  -- Fathom only reveals this on creation, and it is needed to disconnect.
  fathom_webhook_id        text NOT NULL,
  last_refreshed_at        timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER fathom_connections_updated_at
  BEFORE UPDATE ON fathom_connections
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

ALTER TABLE fathom_connections ENABLE ROW LEVEL SECURITY;

CREATE POLICY "own_fathom_connection" ON fathom_connections
  FOR SELECT USING (manager_id = auth.uid());

-- Only what the account page shows. The credentials stay out of reach of the
-- browser even in encrypted form, and only the service role can write.
REVOKE ALL ON TABLE fathom_connections FROM anon, authenticated;
GRANT SELECT (manager_id, calendar_email, created_at) ON TABLE fathom_connections TO authenticated;
GRANT ALL ON TABLE fathom_connections TO service_role;

-- Meetings recorded by Fathom: the private source record behind a 1:1.
--
-- A matched meeting also gets an `interactions` row, which is what the rest of
-- the app reads. This table holds what must not be visible organisation-wide:
-- transcripts, and recordings that turned out not to be 1:1s at all.
--
-- The *_encrypted columns are AES-256-GCM, encrypted by the app with
-- FATHOM_ENCRYPTION_KEY (lib/fathom/encryption.ts). The database never sees
-- the plaintext.

CREATE TABLE fathom_meetings (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recording_id           bigint NOT NULL,
  -- Null for rows that came from the backfill rather than a webhook.
  webhook_id             text,
  manager_id             uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- Null until matched: the organisation is the matched team member's.
  organization_id        uuid REFERENCES organizations(id) ON DELETE CASCADE,
  member_id              uuid REFERENCES team_members(id) ON DELETE SET NULL,
  interaction_id         uuid REFERENCES interactions(id) ON DELETE SET NULL,
  title                  text,
  started_at             timestamptz,
  ended_at               timestamptz,
  url                    text,
  share_url              text,
  invitees               jsonb NOT NULL DEFAULT '[]',
  summary_encrypted      text,
  transcript_encrypted   text,
  action_items_encrypted text,
  payload_encrypted      text NOT NULL,
  -- Provisional until processed_at is set. 'ignored' is only ever set by hand,
  -- and stops the meeting being processed again.
  status                 text NOT NULL DEFAULT 'unmatched'
                         CHECK (status IN ('matched', 'unmatched', 'ignored')),
  -- A claim, so a webhook and a backfill cannot process one meeting twice.
  processing_started_at  timestamptz,
  processed_at           timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  -- Per manager, so one user's recordings can never block another's.
  UNIQUE (manager_id, recording_id),
  UNIQUE (manager_id, webhook_id)
);

CREATE INDEX fathom_meetings_manager_idx ON fathom_meetings (manager_id, started_at DESC);
CREATE INDEX fathom_meetings_member_idx ON fathom_meetings (member_id);
CREATE INDEX fathom_meetings_interaction_idx ON fathom_meetings (interaction_id);

CREATE TRIGGER fathom_meetings_updated_at
  BEFORE UPDATE ON fathom_meetings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

ALTER TABLE fathom_meetings ENABLE ROW LEVEL SECURITY;

-- Stricter than organization_isolation (046) on purpose: membership of the
-- organisation is not enough, only the manager who had the conversation.
-- There is no write policy, so only the server's service role can write.
CREATE POLICY "own_fathom_meetings" ON fathom_meetings
  FOR SELECT USING (
    manager_id = auth.uid()
    AND (organization_id IS NULL OR organization_id = current_organization_id())
  );

-- 049's default privileges grant everything to every API role; narrow them.
REVOKE ALL ON TABLE fathom_meetings FROM anon, authenticated;
GRANT SELECT ON TABLE fathom_meetings TO authenticated;
GRANT ALL ON TABLE fathom_meetings TO service_role;

NOTIFY pgrst, 'reload schema';
