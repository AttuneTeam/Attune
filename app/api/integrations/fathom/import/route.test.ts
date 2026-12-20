import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  user: { current: null as { id: string } | null },
  loadConnection: vi.fn(),
  backfillMeetings: vi.fn(),
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: mocks.after,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: mocks.user.current } }) },
  }),
}));
vi.mock("@/lib/fathom/context", () => ({ getServerContext: () => ({}) }));
vi.mock("@/lib/fathom/connections", () => ({
  loadConnection: mocks.loadConnection,
  ingestContextFor: () => "ctx",
}));
vi.mock("@/lib/fathom/sync", () => ({ backfillMeetings: mocks.backfillMeetings }));

describe("POST /api/integrations/fathom/import", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => {});
    mocks.user.current = { id: "user-1" };
    mocks.loadConnection.mockResolvedValue({ apiKey: "their-key" });
    mocks.backfillMeetings.mockResolvedValue({});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("imports the user's own last 30 days after responding", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-31T00:00:00Z") });
    expect((await POST()).status).toBe(202);
    expect(mocks.loadConnection).toHaveBeenCalledWith({}, { managerId: "user-1" });
    expect(mocks.backfillMeetings).not.toHaveBeenCalled();

    await mocks.after.mock.calls[0][0]();
    expect(mocks.backfillMeetings).toHaveBeenCalledWith(
      "ctx",
      expect.objectContaining({ apiKey: "their-key", since: new Date("2026-12-01T00:00:00Z") }),
    );
  });

  it("needs a signed-in user with a connection", async () => {
    mocks.loadConnection.mockResolvedValue(null);
    expect((await POST()).status).toBe(409);
    mocks.user.current = null;
    expect((await POST()).status).toBe(401);
    expect(mocks.after).not.toHaveBeenCalled();
  });
});
