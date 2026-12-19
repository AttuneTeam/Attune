import { matchOneOnOne } from "./matching";

const OWNER = "owner@example.test";
const alex = { id: "m-alex", email: "alex@example.test", organization_id: "org-1" };
const sam = { id: "m-sam", email: "sam@example.test", organization_id: "org-1" };
const members = [alex, sam, { id: "m-none", email: null, organization_id: "org-1" }];
const invite = (...emails: Array<string | null>) =>
  emails.map((email) => ({ name: null, email }));

describe("matchOneOnOne", () => {
  it("matches a 1:1 with a known report", () => {
    expect(matchOneOnOne(invite(OWNER, "alex@example.test"), OWNER, members)).toEqual({
      status: "matched",
      member: alex,
    });
  });

  it("ignores case and surrounding spaces in emails", () => {
    const result = matchOneOnOne(invite("Owner@Example.test", " ALEX@example.test "), OWNER, members);
    expect(result).toEqual({ status: "matched", member: alex });
  });

  it("matches when the owner is not listed as an invitee", () => {
    expect(matchOneOnOne(invite("alex@example.test"), OWNER, members).status).toBe("matched");
  });

  it("counts a person invited twice once", () => {
    const invitees = invite(OWNER, "alex@example.test", "Alex@example.test");
    expect(matchOneOnOne(invitees, OWNER, members).status).toBe("matched");
  });

  it("ignores Google Calendar room resources, which are not people", () => {
    const invitees = invite(OWNER, "alex@example.test", "c_1@resource.calendar.google.com");
    expect(matchOneOnOne(invitees, OWNER, members).status).toBe("matched");
  });

  it.each([
    ["an unknown attendee", invite(OWNER, "stranger@example.test"), "unknown_attendee"],
    [
      "a group meeting",
      invite(OWNER, "alex@example.test", "sam@example.test"),
      "not_one_on_one",
    ],
    [
      "a known report plus an outsider",
      invite(OWNER, "alex@example.test", "stranger@example.test"),
      "not_one_on_one",
    ],
    [
      "a known report plus someone with no email",
      invite(OWNER, "alex@example.test", null),
      "not_one_on_one",
    ],
    ["only the owner", invite(OWNER), "not_one_on_one"],
    ["no invitees", [], "not_one_on_one"],
    ["one attendee with no email", invite(OWNER, null), "unknown_attendee"],
  ])("leaves %s unmatched", (_label, invitees, reason) => {
    expect(matchOneOnOne(invitees, OWNER, members)).toEqual({ status: "unmatched", reason });
  });

  it("leaves an email that belongs to two team members unmatched", () => {
    const twin = { ...alex, id: "m-alex-2", organization_id: "org-2" };
    expect(matchOneOnOne(invite(OWNER, alex.email), OWNER, [...members, twin])).toEqual({
      status: "unmatched",
      reason: "ambiguous_member",
    });
  });
});
