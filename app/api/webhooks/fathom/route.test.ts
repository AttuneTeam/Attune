import { createHmac } from "node:crypto";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  getIngestContext: vi.fn(),
  storeNewMeeting: vi.fn(),
  processMeeting: vi.fn(),
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: mocks.after,
}));
vi.mock("@/lib/fathom/context", async (original) => ({
  ...(await original<typeof import("@/lib/fathom/context")>()),
  getIngestContext: mocks.getIngestContext,
}));
vi.mock("@/lib/fathom/ingest", () => ({
  storeNewMeeting: mocks.storeNewMeeting,
  processMeeting: mocks.processMeeting,
}));

const SECRET = `whsec_${Buffer.from("a-test-signing-key").toString("base64")}`;
const ctx = { managerId: "manager-1" };
const BODY = JSON.stringify({ recording_id: 42, title: "CONFIDENTIAL title" });

function request(body = BODY, { secret = SECRET, id = "msg_1" } = {}) {
  const timestamp = Math.floor(Date.now() / 1000);
  const key = Buffer.from(secret.slice(6), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return new Request("https://attune.test/api/webhooks/fathom", {
    method: "POST",
    headers: {
      "webhook-id": id,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": `v1,${signature}`,
    },
    body,
  });
}

describe("POST /api/webhooks/fathom", () => {
  let logged: () => string;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("FATHOM_WEBHOOK_SECRET", SECRET);
    const spies = (["log", "info", "warn", "error"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    logged = () => JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    mocks.getIngestContext.mockResolvedValue(ctx);
    mocks.storeNewMeeting.mockResolvedValue("meeting-1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("stores a signed meeting and leaves processing until after the response", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.storeNewMeeting).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ recordingId: 42 }),
      JSON.parse(BODY),
      "msg_1",
    );
    expect(mocks.processMeeting).not.toHaveBeenCalled();

    await mocks.after.mock.calls[0][0]();
    expect(mocks.processMeeting).toHaveBeenCalledWith(ctx, "meeting-1");
  });

  it("rejects a bad signature without touching the database or logging the body", async () => {
    const response = await POST(request(BODY, { secret: "whsec_d3Jvbmc=" }));
    expect(response.status).toBe(401);
    expect(mocks.getIngestContext).not.toHaveBeenCalled();
    expect(logged()).toContain("signature_mismatch");
    expect(logged()).not.toContain("CONFIDENTIAL");
  });

  it("answers 200 and does nothing for a delivery it already has", async () => {
    mocks.storeNewMeeting.mockResolvedValue(null);
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it.each(["not json", "{}"])("rejects a signed body it cannot use: %s", async (body) => {
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(mocks.storeNewMeeting).not.toHaveBeenCalled();
  });

  it("answers 500 when storing fails, so that Fathom sends it again", async () => {
    mocks.storeNewMeeting.mockRejectedValue(new Error("CONFIDENTIAL"));
    expect((await POST(request())).status).toBe(500);
    expect(logged()).not.toContain("CONFIDENTIAL");
  });

  it("answers 500 when the webhook secret is not configured", async () => {
    vi.stubEnv("FATHOM_WEBHOOK_SECRET", "");
    expect((await POST(request())).status).toBe(500);
    expect(mocks.storeNewMeeting).not.toHaveBeenCalled();
  });

  it("logs a processing failure by id only", async () => {
    mocks.processMeeting.mockRejectedValue(new Error("CONFIDENTIAL"));
    await POST(request());
    await mocks.after.mock.calls[0][0]();
    expect(logged()).toContain("meeting-1");
    expect(logged()).not.toContain("CONFIDENTIAL");
  });
});
