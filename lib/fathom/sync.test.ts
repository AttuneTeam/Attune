import { backfillMeetings, parseBackfillArgs, refreshRecentMeetings } from "./sync";
import type { IngestContext } from "./ingest";

const mocks = vi.hoisted(() => ({ syncMeeting: vi.fn(), processMeeting: vi.fn() }));
vi.mock("./ingest", () => mocks);
const separate = vi.hoisted(() => vi.fn());
vi.mock("./separate", () => ({ separateOlderImports: separate }));

const ctx = { ownerEmail: "owner@example.test", managerId: "manager-1" } as IngestContext;
const meeting = (id: number, day: string, email = "alex@example.test") => ({
  recording_id: id,
  title: "CONFIDENTIAL",
  recording_start_time: `${day}T10:00:00Z`,
  calendar_invitees: [{ email: "owner@example.test" }, { email }],
});

describe("syncing from the Fathom API", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  let log: ReturnType<typeof vi.fn<(line: string) => void>>;
  const sleep = vi.fn(async () => {});

  beforeEach(() => {
    vi.resetAllMocks();
    separate.mockResolvedValue({ separated: 0, failed: 0 });
    fetchSpy = vi.fn();
    log = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    mocks.syncMeeting.mockImplementation(async (_ctx, m) => ({
      id: `id-${m.recordingId}`,
      outcome: "pending",
    }));
    mocks.processMeeting.mockResolvedValue("matched");
  });
  afterEach(() => vi.unstubAllGlobals());

  const serve = (...pages: unknown[][]) =>
    pages.forEach((items, i) =>
      fetchSpy.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ items, next_cursor: i < pages.length - 1 ? `cursor-${i}` : null }),
        ),
      ),
    );
  const backfill = (member?: string) =>
    backfillMeetings(ctx, { apiKey: "k", since: new Date("2026-11-01"), member, sleep, log });

  it("stores every page, then analyses oldest first without escalation reminders", async () => {
    serve([meeting(3, "2026-11-20"), meeting(2, "2026-11-10")], [meeting(1, "2026-11-03")]);
    const result = await backfill();

    expect(mocks.processMeeting.mock.calls).toEqual([
      [ctx, "id-1", { allowEscalation: false }],
      [ctx, "id-2", { allowEscalation: false }],
      [ctx, "id-3", { allowEscalation: false }],
    ]);
    expect(result).toMatchObject({ fetched: 3, matched: 3, failed: 0 });
  });

  it("also tidies older imports, whatever their date", async () => {
    separate.mockResolvedValue({ separated: 2, failed: 1 });
    serve([]);
    expect(await backfill()).toMatchObject({ fetched: 0, separated: 2, failed: 1 });
    expect(separate).toHaveBeenCalledWith(ctx, expect.objectContaining({ log }));
  });

  it("does not process meetings that are already up to date", async () => {
    mocks.syncMeeting.mockResolvedValue({ id: "id-1", outcome: "unchanged" });
    serve([meeting(1, "2026-11-03")]);
    expect(await backfill()).toMatchObject({ unchanged: 1, matched: 0 });
    expect(mocks.processMeeting).not.toHaveBeenCalled();
  });

  it("keeps only meetings with the chosen person", async () => {
    serve([meeting(1, "2026-11-03"), meeting(2, "2026-11-04", "Sam@Example.test")]);
    await backfill("sam@example.test");
    expect(mocks.syncMeeting).toHaveBeenCalledTimes(1);
    expect(mocks.syncMeeting.mock.calls[0][1].recordingId).toBe(2);
  });

  it("carries on past a failure and reports it without any content", async () => {
    mocks.processMeeting.mockRejectedValueOnce(new Error("CONFIDENTIAL"));
    serve([meeting(1, "2026-11-03"), meeting(2, "2026-11-04")]);
    expect(await backfill()).toMatchObject({ matched: 1, failed: 1 });
    expect(JSON.stringify(log.mock.calls)).toContain("id-1");
    expect(JSON.stringify(log.mock.calls)).not.toContain("CONFIDENTIAL");
  });

  it("counts a meeting it cannot read as a failure", async () => {
    serve([{ title: "no id" }]);
    expect(await backfill()).toMatchObject({ failed: 1 });
  });

  it("stops starting new work at its deadline and says what is left", async () => {
    serve([meeting(1, "2026-11-03"), meeting(2, "2026-11-04")]);
    let calls = 0;
    const result = await backfillMeetings(ctx, {
      apiKey: "k",
      since: new Date("2026-11-01"),
      sleep,
      log,
      outOfTime: () => calls++ > 0,
    });
    expect(result).toMatchObject({ matched: 1, deferred: 1 });
  });

  it("refreshes only known meetings from the last seven days", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-20T03:00:00Z") });
    try {
      mocks.syncMeeting.mockResolvedValue({ id: "id-1", outcome: "refreshed" });
      serve([meeting(1, "2026-12-18")]);
      expect(await refreshRecentMeetings(ctx, { apiKey: "k", sleep, log })).toMatchObject({
        refreshed: 1,
      });
      const url = new URL(fetchSpy.mock.calls[0][0] as string);
      expect(url.searchParams.get("created_after")).toBe("2026-12-13T03:00:00.000Z");
      expect(mocks.syncMeeting.mock.calls[0][3]).toEqual({ onlyExisting: true });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("parseBackfillArgs", () => {
  const user = ["--user", "me@b.test"];

  it("reads --user, --since and --member", () => {
    expect(
      parseBackfillArgs([...user, "--since", "2026-01-31", "--member", "a@b.test"]),
    ).toEqual({
      user: "me@b.test",
      since: new Date("2026-01-31T00:00:00.000Z"),
      member: "a@b.test",
    });
  });

  it.each([[[]], [["--since", "soon"]], [["--since", "2026-02-31"]], [["--since", "01/02/2026"]]])(
    "rejects %j",
    (args) => {
      expect(() => parseBackfillArgs([...user, ...args])).toThrow("--since <YYYY-MM-DD>");
    },
  );

  it("needs to know whose meetings to import", () => {
    expect(() => parseBackfillArgs(["--since", "2026-01-31"])).toThrow("--user <email>");
  });

  it("rejects a misspelt option rather than backfilling everyone", () => {
    expect(() => parseBackfillArgs([...user, "--since", "2026-01-31", "--membr", "a@b.test"])).toThrow();
  });
});
