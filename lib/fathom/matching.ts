import type { FathomInvitee } from "./payload";

export type MatchCandidate = { id: string; email: string | null; organization_id: string };

export type MatchResult<T extends MatchCandidate> =
  | { status: "matched"; member: T }
  | { status: "unmatched"; reason: "not_one_on_one" | "unknown_attendee" | "ambiguous_member" };

/** Meeting rooms appear as invitees in Google Calendar, but nobody attended. */
const ROOM_SUFFIX = "@resource.calendar.google.com";

export function normaliseEmail(email: string | null): string | null {
  return email?.trim().toLowerCase() || null;
}

/** A 1:1 has exactly one attendee besides the owner, who is exactly one team member. */
export function matchOneOnOne<T extends MatchCandidate>(
  invitees: FathomInvitee[],
  ownerEmail: string,
  members: T[],
): MatchResult<T> {
  const owner = normaliseEmail(ownerEmail);
  const emails = invitees
    .map((invitee) => normaliseEmail(invitee.email))
    .filter((email) => email !== owner && !email?.endsWith(ROOM_SUFFIX));

  // Attendees without an email cannot be told apart, so each one counts.
  const anonymous = emails.filter((email) => email === null).length;
  const known = new Set(emails.filter((email) => email !== null));
  if (known.size + anonymous !== 1) return { status: "unmatched", reason: "not_one_on_one" };
  if (anonymous) return { status: "unmatched", reason: "unknown_attendee" };

  const [email] = known;
  const matches = members.filter((member) => normaliseEmail(member.email) === email);
  if (matches.length === 0) return { status: "unmatched", reason: "unknown_attendee" };
  if (matches.length > 1) return { status: "unmatched", reason: "ambiguous_member" };
  return { status: "matched", member: matches[0] };
}
