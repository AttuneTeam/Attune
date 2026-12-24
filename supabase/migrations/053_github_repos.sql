-- GitHub: which repos an organisation follows, and the GitHub App installation
-- each one is read through. No credentials are stored: the server mints a
-- short-lived token from the installation id when it needs one.

CREATE TABLE github_installations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- GitHub's own id. The same installation can serve several organisations.
  installation_id bigint NOT NULL,
  account_login   text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, installation_id),
  -- Target for the composite key below.
  UNIQUE (id, organization_id)
);

CREATE TABLE github_tracked_repos (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  github_installation_id uuid NOT NULL,
  -- GitHub's numeric id, which survives a rename.
  repo_id                bigint NOT NULL,
  full_name              text NOT NULL,
  private                boolean NOT NULL DEFAULT true,
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, repo_id),
  -- Both columns, so a repo can never be read through another organisation's
  -- installation.
  FOREIGN KEY (github_installation_id, organization_id)
    REFERENCES github_installations (id, organization_id) ON DELETE CASCADE
);

CREATE INDEX github_tracked_repos_installation_idx
  ON github_tracked_repos (github_installation_id);

ALTER TABLE github_installations ENABLE ROW LEVEL SECURITY;
ALTER TABLE github_tracked_repos ENABLE ROW LEVEL SECURITY;

-- Read only. Writing here grants access to private code activity, so the server
-- does it, after checking with GitHub what the person can see.
CREATE POLICY "organization_read" ON github_installations
  FOR SELECT USING (organization_id = current_organization_id());
CREATE POLICY "organization_read" ON github_tracked_repos
  FOR SELECT USING (organization_id = current_organization_id());

-- 049's default privileges grant everything to every API role; narrow them.
REVOKE ALL ON TABLE github_installations, github_tracked_repos FROM anon, authenticated;
GRANT SELECT ON TABLE github_installations, github_tracked_repos TO authenticated;
GRANT ALL ON TABLE github_installations, github_tracked_repos TO service_role;

-- Replaces an organisation's whole list in one transaction, so a failure part
-- way cannot leave it half saved. `p_repos` is
-- [{installation_id, account_login, repo_id, full_name, private}].
CREATE FUNCTION set_github_tracked_repos(p_organization_id uuid, p_repos jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  -- Two saves at once would otherwise merge into a list nobody chose.
  PERFORM 1 FROM organizations WHERE id = p_organization_id FOR UPDATE;

  INSERT INTO github_installations (organization_id, installation_id, account_login)
  SELECT DISTINCT ON ((r->>'installation_id')::bigint)
    p_organization_id, (r->>'installation_id')::bigint, r->>'account_login'
  FROM jsonb_array_elements(p_repos) r
  ON CONFLICT (organization_id, installation_id)
    DO UPDATE SET account_login = EXCLUDED.account_login;

  DELETE FROM github_tracked_repos
  WHERE organization_id = p_organization_id
    AND repo_id NOT IN (SELECT (r->>'repo_id')::bigint FROM jsonb_array_elements(p_repos) r);

  INSERT INTO github_tracked_repos
    (organization_id, github_installation_id, repo_id, full_name, private)
  SELECT p_organization_id, i.id, (r->>'repo_id')::bigint, r->>'full_name', (r->>'private')::boolean
  FROM jsonb_array_elements(p_repos) r
  JOIN github_installations i
    ON i.organization_id = p_organization_id
   AND i.installation_id = (r->>'installation_id')::bigint
  ON CONFLICT (organization_id, repo_id) DO UPDATE SET
    github_installation_id = EXCLUDED.github_installation_id,
    full_name = EXCLUDED.full_name,
    private = EXCLUDED.private;

  DELETE FROM github_installations i
  WHERE i.organization_id = p_organization_id
    AND NOT EXISTS (SELECT 1 FROM github_tracked_repos t WHERE t.github_installation_id = i.id);
END;
$$;

REVOKE ALL ON FUNCTION set_github_tracked_repos(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION set_github_tracked_repos(uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
