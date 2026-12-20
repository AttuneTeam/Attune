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
  recording_id           bigint NOT NULL UNIQUE,
  -- Null for rows that came from the backfill rather than a webhook.
  webhook_id             text UNIQUE,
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
  updated_at             timestamptz NOT NULL DEFAULT now()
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
