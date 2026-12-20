import { GET } from "./route";

const mocks = vi.hoisted(() => ({ getIngestContext: vi.fn(), refreshRecentMeetings: vi.fn() }));
vi.mock("@/lib/fathom/context", () => ({
  getIngestContext: mocks.getIngestContext,
  requireEnv: () => "test-key",
}));
vi.mock("@/lib/fathom/sync", () => ({ refreshRecentMeetings: mocks.refreshRecentMeetings }));

const request = (authorization?: string) =>
  new Request("https://attune.test/api/cron/fathom-refresh", {
    headers: authorization ? { authorization } : {},
  });

describe("GET /api/cron/fathom-refresh", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("CRON_SECRET", "cron-secret");
    vi.stubEnv("FATHOM_REFRESH_ENABLED", "true");
    mocks.refreshRecentMeetings.mockResolvedValue({ refreshed: 1, failed: 0 });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("refreshes when enabled and called with the cron secret", async () => {
    const response = await GET(request("Bearer cron-secret"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ refreshed: 1, failed: 0 });
  });

  it.each([undefined, "Bearer wrong", "cron-secret"])("rejects authorization %s", async (header) => {
    expect((await GET(request(header))).status).toBe(401);
    expect(mocks.refreshRecentMeetings).not.toHaveBeenCalled();
  });

  it("rejects everyone when no cron secret is configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(request("Bearer "))).status).toBe(401);
    expect((await GET(request("Bearer undefined"))).status).toBe(401);
  });

  it("does nothing unless switched on", async () => {
    vi.stubEnv("FATHOM_REFRESH_ENABLED", "");
    const response = await GET(request("Bearer cron-secret"));
    expect(await response.json()).toEqual({ disabled: true });
    expect(mocks.refreshRecentMeetings).not.toHaveBeenCalled();
  });
});
