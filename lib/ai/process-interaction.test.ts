import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fakeSupabase, type RecordedQuery } from "@/lib/test-utils/fakeSupabase";
import { markdownToTiptapJson } from "./markdownToTiptap";
import { startInteractionAnalysis } from "./process-interaction";

/**
 * The agent loop is real; only the models behind it are scripted. These tests
 * cover what a caller without a browser session depends on.
 */

const mocks = vi.hoisted(() => ({
  generateObject: vi.fn(),
  embedInteraction: vi.fn(),
  foldPersona: vi.fn(),
  model: { current: null as unknown },
}));

vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateObject: mocks.generateObject,
}));
vi.mock("@ai-sdk/openai", () => ({ openai: () => mocks.model.current }));
vi.mock("./embeddings", () => ({ embedInteraction: mocks.embedInteraction }));
vi.mock("./member-persona", () => ({ foldPersona: mocks.foldPersona }));

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** A model that calls each named tool in turn, then stops. */
function modelCalling(...calls: Array<{ toolName: string; input?: unknown }>) {
  let step = 0;
  return new MockLanguageModelV3({
    doStream: async () => {
      const call = calls[step++];
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: "stream-start" as const, warnings: [] },
            ...(call
              ? [
                  {
                    type: "tool-call" as const,
                    toolCallId: `call-${step}`,
                    toolName: call.toolName,
                    input: JSON.stringify(call.input ?? {}),
                  },
                ]
              : []),
            {
              type: "finish" as const,
              finishReason: {
                unified: call ? ("tool-calls" as const) : ("stop" as const),
                raw: undefined,
              },
              usage,
            },
          ],
        }),
      };
    },
  });
}

const ownNotes = markdownToTiptapJson("word ".repeat(40));
const interaction = {
  id: "int-1",
  raw_json_notes: ownNotes as unknown,
  manager_id: "manager-1",
  participant_id: "member-1",
  organization_id: "org-1",
  team_members: {
    id: "member-1",
    name: "Alex",
    level: null,
    role_description: null,
    team_id: null,
  },
};

function database(row: typeof interaction | null = interaction) {
  return fakeSupabase((query: RecordedQuery) => {
    if (query.table === "interactions" && query.op === "select") {
      return query.single
        ? { data: row, error: null }
        : {
            data: [
              {
                scheduled_at: "2026-12-01T10:00:00Z",
                ai_summary: "Summary",
                key_themes: ["Roadmap"],
                sentiment_score: 0.1,
              },
            ],
            error: null,
          };
    }
    return { data: null, error: null };
  });
}

const start = (
  client: SupabaseClient,
  options: Partial<Parameters<typeof startInteractionAnalysis>[1]> = {},
) =>
  startInteractionAnalysis(client, {
    interactionId: "int-1",
    managerId: "manager-1",
    ...options,
  });

describe("startInteractionAnalysis", () => {
  let errorLog: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.embedInteraction.mockResolvedValue(undefined);
    mocks.foldPersona.mockResolvedValue(undefined);
    mocks.generateObject.mockImplementation(async ({ prompt }: { prompt: string }) => ({
      object: prompt.includes("Manager read:")
        ? { nudges: [] }
        : prompt.includes("Recent interaction summaries")
          ? { bullets: ["a", "b", "c"] }
          : { summary: "Summary", sentiment: 0.1, keyThemes: ["Roadmap"] },
    }));
    mocks.model.current = modelCalling({ toolName: "summarize_interaction" });
  });
  afterEach(() => vi.restoreAllMocks());

  it("does not analyse another manager's interaction", async () => {
    const { client } = database({ ...interaction, manager_id: "someone-else" });
    expect(await start(client)).toEqual({ status: "not_found" });
  });

  it("skips notes that are too short to say anything about", async () => {
    const { client } = database({ ...interaction, raw_json_notes: null });
    expect(await start(client)).toEqual({ status: "skipped" });
  });

  it("analyses extra notes alongside the manager's own, without saving them over", async () => {
    const { client, queries } = database();
    const analysis = await start(client, {
      extraNotes: markdownToTiptapJson("Fathom recap goes here"),
    });
    if (analysis.status !== "started") throw new Error("expected analysis to start");
    await analysis.settle();

    const summaryPrompt = mocks.generateObject.mock.calls[0][0].prompt;
    expect(summaryPrompt).toContain("word word");
    expect(summaryPrompt).toContain("Fathom recap goes here");
    // Search is shared with the organisation, so it gets the analysis instead.
    const searchable = JSON.stringify(mocks.embedInteraction.mock.calls[0][1]);
    expect(searchable).toContain("word word");
    expect(searchable).toContain("Summary");
    expect(searchable).not.toContain("Fathom recap");
    const saved = queries.filter((q) => q.table === "interactions" && q.op === "update");
    expect(saved).toHaveLength(1);
    expect(saved[0].payload).toEqual({
      ai_summary: "Summary",
      sentiment_score: 0.1,
      key_themes: ["Roadmap"],
    });
  });

  it("settles only after the embeddings, manager read and persona are finished", async () => {
    const finished: string[] = [];
    const later = (name: string) => () =>
      new Promise<void>((resolve) =>
        setTimeout(() => {
          finished.push(name);
          resolve();
        }, 20),
      );
    mocks.embedInteraction.mockImplementation(later("embed"));
    mocks.foldPersona.mockImplementation(later("persona"));

    const { client, queries } = database();
    const analysis = await start(client);
    if (analysis.status !== "started") throw new Error("expected analysis to start");
    await analysis.settle();

    expect(finished.sort()).toEqual(["embed", "persona"]);
    expect(queries.some((q) => q.table === "team_members" && q.op === "update")).toBe(true);
  });

  it("names the interaction's organisation on every write that needs one", async () => {
    // With no browser session the column default cannot work it out.
    mocks.model.current = modelCalling(
      { toolName: "summarize_interaction" },
      { toolName: "create_escalation_reminder", input: { reason: "pattern", daysUntilDue: 3 } },
    );
    const { client, queries } = database();
    const analysis = await start(client);
    if (analysis.status !== "started") throw new Error("expected analysis to start");
    await analysis.settle();

    const reminder = queries.find((q) => q.table === "personal_items");
    expect(reminder?.payload).toMatchObject({ organization_id: "org-1", user_id: "manager-1" });
    expect(mocks.embedInteraction.mock.calls[0][2]).toEqual({
      supabase: client,
      organizationId: "org-1",
    });
    expect(mocks.foldPersona.mock.calls[0][1]).toMatchObject({ organizationId: "org-1" });
    expect(
      queries.find((q) => q.table === "org_context")?.filters,
    ).toContainEqual({ column: "organization_id", value: "org-1" });
  });

  it("offers no escalation reminder when told not to", async () => {
    const model = modelCalling({ toolName: "summarize_interaction" });
    mocks.model.current = model;
    const { client } = database();
    const analysis = await start(client, { allowEscalation: false });
    if (analysis.status !== "started") throw new Error("expected analysis to start");
    await analysis.settle();
    const tools = model.doStreamCalls[0].tools?.map((t) => t.name);
    expect(tools).toContain("summarize_interaction");
    expect(tools).not.toContain("create_escalation_reminder");
  });

  it("fails to settle when nothing was summarised, so the caller can retry", async () => {
    mocks.model.current = modelCalling();
    const { client } = database();
    const analysis = await start(client);
    if (analysis.status !== "started") throw new Error("expected analysis to start");
    await expect(analysis.settle()).rejects.toThrow("Interaction analysis did not complete");
  });

  it("never logs what was said when a model call fails", async () => {
    const failure = Object.assign(new Error("bad request: CONFIDENTIAL"), {
      requestBodyValues: { prompt: "CONFIDENTIAL" },
      statusCode: 400,
    });
    mocks.model.current = new MockLanguageModelV3({
      doStream: async () => {
        throw failure;
      },
    });
    const { client } = database();
    const analysis = await start(client);
    if (analysis.status !== "started") throw new Error("expected analysis to start");
    await expect(analysis.settle()).rejects.toThrow("Interaction analysis did not complete");
    expect(errorLog).toHaveBeenCalled();
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("CONFIDENTIAL");
  });
});
