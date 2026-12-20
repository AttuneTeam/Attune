import { parseFathomMeeting } from "./payload";

const full = {
  recording_id: 123,
  title: "Sam / Alex",
  meeting_title: "Weekly 1:1",
  url: "https://fathom.video/calls/1",
  share_url: "https://fathom.video/share/1",
  created_at: "2026-12-01T10:30:00Z",
  recording_start_time: "2026-12-01T10:00:00Z",
  recording_end_time: "2026-12-01T10:29:30Z",
  calendar_invitees: [
    { name: "Alex", email: "alex@example.test", email_domain: "example.test", is_external: false },
  ],
  default_summary: { template_name: "1:1", markdown_formatted: "## Topics\n- Roadmap" },
  transcript: [{ speaker: { display_name: "Alex" }, text: "Hello", timestamp: "00:00:01" }],
  action_items: [
    {
      description: "Send the doc",
      completed: false,
      assignee: { name: "Alex", email: "alex@example.test", team: null },
    },
  ],
};

describe("parseFathomMeeting", () => {
  it("maps a full payload", () => {
    expect(parseFathomMeeting(full)).toEqual({
      recordingId: 123,
      title: "Weekly 1:1",
      url: "https://fathom.video/calls/1",
      shareUrl: "https://fathom.video/share/1",
      startedAt: "2026-12-01T10:00:00.000Z",
      endedAt: "2026-12-01T10:29:30.000Z",
      invitees: [{ name: "Alex", email: "alex@example.test" }],
      summaryMarkdown: "## Topics\n- Roadmap",
      transcript: [{ speaker: "Alex", text: "Hello", timestamp: "00:00:01" }],
      actionItems: [
        { description: "Send the doc", completed: false, assigneeEmail: "alex@example.test" },
      ],
    });
  });

  it("accepts a payload with only a recording id", () => {
    expect(parseFathomMeeting({ recording_id: 7 })).toEqual({
      recordingId: 7,
      title: null,
      url: null,
      shareUrl: null,
      startedAt: null,
      endedAt: null,
      invitees: [],
      summaryMarkdown: null,
      transcript: null,
      actionItems: [],
    });
  });

  it("treats explicit nulls like missing fields", () => {
    const nulled = Object.fromEntries(Object.keys(full).map((k) => [k, null]));
    expect(parseFathomMeeting({ ...nulled, recording_id: 7 })).toEqual(
      parseFathomMeeting({ recording_id: 7 }),
    );
  });

  it("falls back to title when the calendar title is missing", () => {
    expect(parseFathomMeeting({ ...full, meeting_title: null })?.title).toBe("Sam / Alex");
  });

  it("falls back to created_at when the start time is missing", () => {
    expect(parseFathomMeeting({ ...full, recording_start_time: null })?.startedAt).toBe(
      "2026-12-01T10:30:00.000Z",
    );
  });

  it("drops a malformed optional field without losing the meeting", () => {
    const parsed = parseFathomMeeting({
      ...full,
      transcript: "not an array",
      recording_end_time: "not a date",
      action_items: [{ completed: true }, full.action_items[0]],
    });
    expect(parsed?.transcript).toBeNull();
    expect(parsed?.endedAt).toBeNull();
    expect(parsed?.actionItems).toHaveLength(1);
    expect(parsed?.summaryMarkdown).toBe("## Topics\n- Roadmap");
  });

  it("keeps an invitee with no email, because they still attended", () => {
    const parsed = parseFathomMeeting({ ...full, calendar_invitees: [{ name: "Guest" }] });
    expect(parsed?.invitees).toEqual([{ name: "Guest", email: null }]);
  });

  it("marks malformed invitees as unknown attendees rather than dropping them", () => {
    // Dropping one could turn a group meeting into an apparent 1:1.
    const parsed = parseFathomMeeting({
      ...full,
      calendar_invitees: [full.calendar_invitees[0], "someone"],
    });
    expect(parsed?.invitees).toEqual([
      { name: "Alex", email: "alex@example.test" },
      { name: null, email: null },
    ]);
  });

  it.each([null, "text", [], {}, { recording_id: "abc" }, { recording_id: 1.5 }])(
    "rejects %j, which has no usable recording id",
    (value) => {
      expect(parseFathomMeeting(value)).toBeNull();
    },
  );
});
