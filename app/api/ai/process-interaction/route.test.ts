import { NextRequest } from "next/server";
import { extractPlainText } from "@/lib/ai/prompts";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ start: vi.fn(), load: vi.fn() }));
vi.mock("@/lib/ai/process-interaction", () => ({ startInteractionAnalysis: mocks.start }));
vi.mock("@/lib/fathom/recordings", () => ({ loadFathomRecordings: mocks.load }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
  }),
}));

const process = () =>
  POST(
    new NextRequest("http://localhost/api/ai/process-interaction", {
      method: "POST",
      body: JSON.stringify({ interactionId: "i-1" }),
    }),
  );

describe("the Process button", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.start.mockResolvedValue({ status: "skipped" });
  });

  it("includes Fathom's summary, which is not part of the notes", async () => {
    mocks.load.mockResolvedValue([{ id: "m", url: null, summary: "Roadmap risks" }]);
    await process();
    expect(mocks.load.mock.calls[0][1]).toEqual({ interactionId: "i-1", managerId: "user-1" });
    expect(extractPlainText(mocks.start.mock.calls[0][1].extraNotes)).toBe("Roadmap risks");
  });

  it("analyses only the notes when there is no recording", async () => {
    mocks.load.mockResolvedValue([]);
    await process();
    expect(mocks.start.mock.calls[0][1].extraNotes).toBeUndefined();
  });
});
