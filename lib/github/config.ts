import { hkdfSync } from "node:crypto";

export const MAX_TRACKED_REPOS = 30;

export type GitHubAppConfig = {
  slug: string;
  clientId: string;
  clientSecret: string;
  privateKey: string;
};

/** Null when the app has not been registered, so the rest of Attune still works. */
export function getGitHubConfig(): GitHubAppConfig | null {
  const slug = process.env.GITHUB_APP_SLUG;
  const clientId = process.env.GITHUB_APP_CLIENT_ID;
  const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET;
  // Env files and Vercel often hold the PEM on one line, with \n written out.
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!slug || !clientId || !clientSecret || !privateKey) return null;
  return { slug, clientId, clientSecret, privateKey };
}

export function requireGitHubConfig(): GitHubAppConfig {
  const config = getGitHubConfig();
  if (!config) throw new Error("The GitHub App is not configured");
  return config;
}

/** Seals the sign-in cookies. Derived, so there is no extra secret to manage. */
export function cookieKey({ clientSecret }: GitHubAppConfig): Buffer {
  return Buffer.from(hkdfSync("sha256", clientSecret, "", "attune-github-cookies", 32));
}
