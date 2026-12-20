import { randomBytes } from "node:crypto";
import { decryptText, encryptText } from "@/lib/fathom/encryption";
import type { IngestContext } from "@/lib/fathom/ingest";
import { processMeeting, storeNewMeeting, syncMeeting } from "@/lib/fathom/ingest";
import { parseFathomMeeting } from "@/lib/fathom/payload";
import { loadFathomRecordings } from "@/lib/fathom/recordings";
import { separateOlderImports } from "@/lib/fathom/separate";
import { extractPlainText } from "@/lib/ai/prompts";
import { markdownToTiptapJson } from "@/lib/ai/markdownToTiptap";
import { adminClient, createTenant, isStackAvailable, SKIP_MESSAGE, type Tenant } from "./harness";

const suite = isStackAvailable() ? describe : describe.skip;
if (!isStackAvailable()) console.warn(SKIP_MESSAGE);

// Ingestion is real down to Postgres. Only the AI behind it is replaced.
const analysis = vi.hoisted(() => ({ start: vi.fn(), settle: vi.fn() }));
vi.mock("@/lib/ai/process-interaction", () => ({ startInteractionAnalysis: analysis.start }));
const embed = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ai/embeddings", () => ({ embedInteraction: embed }));

const SUMMARY = "## Topics\n- Roadmap risks";
let nextRecordingId = Date.now();

suite("Fathom meetings", () => {
  let a: Tenant;
  let b: Tenant;
  let ctx: IngestContext;
  const reportEmail = "report@example.test";

  beforeAll(async () => {
    a = await createTenant("fathom-a");
    b = await createTenant("fathom-b");
    for (const t of [a, b]) {
      await t.client.from("team_members").update({ email: reportEmail }).eq("id", t.seed.memberId);
    }
    ctx = {
      supabase: adminClient(),
      managerId: a.userId,
      ownerEmail: a.email,
      encryptionKey: randomBytes(32),
    };
  });

  afterAll(async () => {
    await a?.destroy();
    await b?.destroy();
  });

  beforeEach(() => {
    embed.mockReset().mockResolvedValue(undefined);
    analysis.settle.mockReset().mockResolvedValue(undefined);
    analysis.start.mockReset().mockResolvedValue({ status: "started", settle: analysis.settle });
  });

  const payload = (overrides: Record<string, unknown> = {}) => ({
    recording_id: nextRecordingId++,
    title: "Weekly 1:1",
    // Long past, and far apart so that no two tests share a day.
    recording_start_time: new Date(Date.UTC(2005, 0, 1) + (nextRecordingId % 2000) * 3 * 86_400_000).toISOString(),
    calendar_invitees: [{ email: a.email }, { email: reportEmail }],
    default_summary: { markdown_formatted: SUMMARY },
    action_items: [
      { description: "Send the doc", completed: false, assignee: { email: reportEmail } },
      { description: "Book the room", completed: true, assignee: { email: a.email } },
    ],
    ...overrides,
  });
  const store = async (raw: Record<string, unknown>, webhookId: string | null = null) => {
    const id = await storeNewMeeting(ctx, parseFathomMeeting(raw)!, raw, webhookId);
    if (!id) throw new Error("expected a new meeting");
    return id;
  };
  const sync = (raw: Record<string, unknown>) => syncMeeting(ctx, parseFathomMeeting(raw)!, raw);
  const row = async (table: string, id: string) =>
    (await ctx.supabase.from(table).select("*").eq("id", id).single()).data!;
  const interactionOf = async (meetingId: string) =>
    row("interactions", (await row("fathom_meetings", meetingId)).interaction_id);

  describe("access", () => {
    it("lets only the owning manager read a meeting, and nobody write one", async () => {
      const id = await store(payload());
      await processMeeting(ctx, id);

      const own = await a.client.from("fathom_meetings").select("id").eq("id", id);
      expect(own.data).toHaveLength(1);
      const other = await b.client.from("fathom_meetings").select("id").eq("id", id);
      expect(other.data ?? []).toEqual([]);

      const update = await a.client.from("fathom_meetings").update({ title: "x" }).eq("id", id);
      expect(update.error?.code).toBe("42501");
      const insert = await a.client
        .from("fathom_meetings")
        .insert({ recording_id: 1, manager_id: a.userId, payload_encrypted: "x" });
      expect(insert.error?.code).toBe("42501");
    });

    it("hides a meeting from another member of the same organisation", async () => {
      const id = await store(payload());
      await processMeeting(ctx, id);
      const { organization_id } = await row("fathom_meetings", id);
      await ctx.supabase
        .from("organization_memberships")
        .insert({ organization_id, user_id: b.userId, role: "member" });
      try {
        const peek = (table: string, rowId: string) =>
          b.client
            .from(table)
            .select("id")
            .eq("id", rowId)
            .setHeader("x-organization-id", organization_id);
        // Proves the membership works, so the empty result below means something.
        expect((await peek("team_members", a.seed.memberId)).data).toHaveLength(1);
        expect((await peek("fathom_meetings", id)).data).toEqual([]);
      } finally {
        await ctx.supabase
          .from("organization_memberships")
          .delete()
          .match({ organization_id, user_id: b.userId });
      }
    });

    it("stores no readable conversation content", async () => {
      const id = await store(
        payload({ transcript: [{ speaker: null, text: "TRANSCRIPT-WORDS", timestamp: null }] }),
      );
      const stored = JSON.stringify(await row("fathom_meetings", id));
      for (const secret of ["TRANSCRIPT-WORDS", "Roadmap risks", "Send the doc"]) {
        expect(stored).not.toContain(secret);
      }
    });
  });

  describe("dedupe", () => {
    it("stores a repeated webhook id once", async () => {
      await store(payload(), "msg-repeat");
      const again = payload();
      expect(
        await storeNewMeeting(ctx, parseFathomMeeting(again)!, again, "msg-repeat"),
      ).toBeNull();
    });

    it("stores a repeated recording id once", async () => {
      const raw = payload();
      await store(raw, "msg-first");
      expect(await storeNewMeeting(ctx, parseFathomMeeting(raw)!, raw, "msg-second")).toBeNull();
    });

    it("lets two users each store the same recording and webhook id", async () => {
      const raw = payload();
      await store(raw, "msg-shared");
      const other = { ...ctx, managerId: b.userId, ownerEmail: b.email };
      expect(await storeNewMeeting(other, parseFathomMeeting(raw)!, raw, "msg-shared")).toBeTruthy();
    });

    it("processes a meeting once when two workers race for it", async () => {
      const id = await store(payload());
      const outcomes = await Promise.all([processMeeting(ctx, id), processMeeting(ctx, id)]);
      expect(outcomes.sort()).toEqual(["matched", "skipped"]);
      expect(analysis.start).toHaveBeenCalledTimes(1);
    });
  });

  describe("processing", () => {
    it("turns a matched meeting into an interaction with labelled action items, leaving the notes empty", async () => {
      const id = await store(payload({ recording_end_time: null }));
      expect(await processMeeting(ctx, id)).toBe("matched");

      const meeting = await row("fathom_meetings", id);
      expect(meeting).toMatchObject({ status: "matched", member_id: a.seed.memberId });
      expect(meeting.processed_at).not.toBeNull();

      const interaction = await interactionOf(id);
      expect(interaction).toMatchObject({
        participant_id: a.seed.memberId,
        manager_id: a.userId,
        organization_id: meeting.organization_id,
        status: "completed",
        title: "Weekly 1:1",
      });
      expect(interaction.raw_json_notes).toBeNull();

      const { data: items } = await ctx.supabase
        .from("action_items")
        .select("description, status, assignee_id, user_id, source")
        .eq("interaction_id", interaction.id)
        .order("description");
      expect(items).toEqual([
        {
          description: "Book the room",
          status: "done",
          assignee_id: null,
          user_id: a.userId,
          source: "fathom",
        },
        {
          description: "Send the doc",
          status: "open",
          assignee_id: a.seed.memberId,
          user_id: a.userId,
          source: "fathom",
        },
      ]);
      expect(analysis.start).toHaveBeenCalledWith(
        ctx.supabase,
        expect.objectContaining({ interactionId: interaction.id, managerId: a.userId }),
      );
      const { extraNotes } = analysis.start.mock.calls[0][1];
      expect(extractPlainText(extraNotes)).toContain("Roadmap risks");
    });

    it("leaves a group meeting unmatched and does not analyse it", async () => {
      const id = await store(
        payload({
          calendar_invitees: [
            { email: a.email },
            { email: reportEmail },
            { email: "other@example.test" },
          ],
        }),
      );
      expect(await processMeeting(ctx, id)).toBe("unmatched");
      expect(await row("fathom_meetings", id)).toMatchObject({
        status: "unmatched",
        interaction_id: null,
        member_id: null,
      });
      expect(analysis.start).not.toHaveBeenCalled();
    });

    it("links a 1:1 already planned for that day, keeping the manager's own notes", async () => {
      const raw = payload();
      const notes = markdownToTiptapJson("My own notes");
      const planned = await a.client
        .from("interactions")
        .insert({
          participant_id: a.seed.memberId,
          manager_id: a.userId,
          scheduled_at: raw.recording_start_time,
          status: "upcoming",
          title: "Planned",
          raw_json_notes: notes,
        })
        .select("id")
        .single();
      const id = await store(raw);
      await processMeeting(ctx, id);

      const interaction = await interactionOf(id);
      expect(interaction).toMatchObject({
        id: planned.data!.id,
        status: "completed",
        title: "Planned",
        raw_json_notes: notes,
      });
      const { extraNotes } = analysis.start.mock.calls[0][1];
      expect(extractPlainText(extraNotes)).toContain("Roadmap risks");
    });

    it("ignores a team member planted under the manager's name in someone else's organisation", async () => {
      const planted = await b.client
        .from("team_members")
        .insert({ manager_id: a.userId, name: "Planted", email: "planted@example.test" });
      // If this starts failing with 42501, the gap is closed at the source.
      expect(planted.error).toBeNull();
      const id = await store(
        payload({ calendar_invitees: [{ email: a.email }, { email: "planted@example.test" }] }),
      );
      expect(await processMeeting(ctx, id)).toBe("unmatched");
    });

    it("does not send the transcript to the analysis", async () => {
      const id = await store(
        payload({ transcript: [{ speaker: null, text: "TRANSCRIPT-WORDS", timestamp: null }] }),
      );
      await processMeeting(ctx, id);
      expect(JSON.stringify(analysis.start.mock.calls[0][1])).not.toContain("TRANSCRIPT-WORDS");
      expect(JSON.stringify(await interactionOf(id))).not.toContain("TRANSCRIPT-WORDS");
    });

    it("can be retried after a failed analysis without duplicating anything", async () => {
      analysis.settle.mockRejectedValueOnce(new Error("model down"));
      const id = await store(payload());
      await expect(processMeeting(ctx, id)).rejects.toThrow("model down");
      expect((await row("fathom_meetings", id)).processed_at).toBeNull();
      const first = await interactionOf(id);

      expect(await processMeeting(ctx, id)).toBe("matched");
      expect((await interactionOf(id)).id).toBe(first.id);
      const { data: items } = await ctx.supabase
        .from("action_items")
        .select("id")
        .eq("interaction_id", first.id);
      expect(items).toHaveLength(2);
    });
  });

  describe("showing a recording on its interaction", () => {
    const load = (t: Tenant, interactionId: string) =>
      loadFathomRecordings(t.client, { interactionId, managerId: t.userId });
    beforeEach(() => vi.stubEnv("FATHOM_ENCRYPTION_KEY", ctx.encryptionKey.toString("base64")));
    afterEach(() => vi.unstubAllEnvs());

    it("gives its manager the summary and a link, and anyone else nothing", async () => {
      const id = await store(payload({ url: "https://fathom.video/calls/1" }));
      await processMeeting(ctx, id);
      const { interaction_id } = await row("fathom_meetings", id);
      expect(await load(a, interaction_id)).toEqual([
        { id, url: "https://fathom.video/calls/1", summary: SUMMARY },
      ]);
      expect(await load(b, interaction_id)).toEqual([]);
    });

    it("still returns the recording when its summary cannot be read", async () => {
      const id = await store(payload());
      await processMeeting(ctx, id);
      vi.stubEnv("FATHOM_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const { interaction_id } = await row("fathom_meetings", id);
      expect(await load(a, interaction_id)).toMatchObject([{ id, summary: null }]);
      expect(error).toHaveBeenCalled();
      error.mockRestore();
    });
  });

  describe("tidying 1:1s imported before summaries were kept apart", () => {
    /** The state the first version left: the summary as notes, nothing labelled. */
    const importedBefore = async (notes: unknown = markdownToTiptapJson(SUMMARY)) => {
      const id = await store(payload());
      await processMeeting(ctx, id);
      const { interaction_id, organization_id } = await row("fathom_meetings", id);
      const db = ctx.supabase;
      await db.from("fathom_meetings").update({ notes_separated: false }).eq("id", id);
      await db
        .from("interactions")
        .update({ raw_json_notes: notes, ai_summary: "Short analysis" })
        .eq("id", interaction_id);
      await db.from("action_items").update({ source: null }).eq("interaction_id", interaction_id);
      await db.from("action_items").insert({
        interaction_id,
        organization_id,
        user_id: a.userId,
        description: "Typed by me",
      });
      const chunk = await db
        .from("embeddings")
        .insert({ interaction_id, organization_id, content: "Roadmap risks" });
      expect(chunk.error).toBeNull();
      return { id, interactionId: interaction_id as string };
    };
    const tidy = () => separateOlderImports(ctx, { log: () => {}, outOfTime: () => false });

    it("clears copied notes, labels Fathom's items and removes the summary from search", async () => {
      const { id, interactionId } = await importedBefore();
      expect(await tidy()).toEqual({ separated: 1, failed: 0 });

      expect((await row("interactions", interactionId)).raw_json_notes).toBeNull();
      const { data: items } = await ctx.supabase
        .from("action_items")
        .select("description, source")
        .eq("interaction_id", interactionId)
        .order("description");
      expect(items).toEqual([
        { description: "Book the room", source: "fathom" },
        { description: "Send the doc", source: "fathom" },
        { description: "Typed by me", source: null },
      ]);
      const chunks = await ctx.supabase
        .from("embeddings")
        .select("content")
        .eq("interaction_id", interactionId);
      expect(chunks.data).toEqual([]);
      expect(extractPlainText(embed.mock.calls[0][1])).toBe("Short analysis");
      expect((await row("fathom_meetings", id)).notes_separated).toBe(true);
      expect(await tidy()).toEqual({ separated: 0, failed: 0 });
    });

    it("keeps notes the manager has added to", async () => {
      const mixed = markdownToTiptapJson(`${SUMMARY}\n\nMy own thought`);
      const { interactionId } = await importedBefore(mixed);
      await tidy();
      expect((await row("interactions", interactionId)).raw_json_notes).toEqual(mixed);
    });

    it("tries again next time if search could not be updated", async () => {
      const { interactionId } = await importedBefore();
      embed.mockRejectedValueOnce(new Error("model down"));
      expect(await tidy()).toEqual({ separated: 0, failed: 1 });
      expect(await tidy()).toEqual({ separated: 1, failed: 0 });
      expect((await row("interactions", interactionId)).raw_json_notes).toBeNull();
    });

    it("leaves other users' recordings alone", async () => {
      const { id } = await importedBefore();
      const other = { ...ctx, managerId: b.userId, ownerEmail: b.email };
      expect(
        await separateOlderImports(other, { log: () => {}, outOfTime: () => false }),
      ).toEqual({ separated: 0, failed: 0 });
      expect((await row("fathom_meetings", id)).notes_separated).toBe(false);
      await tidy();
    });
  });

  describe("syncing from the API", () => {
    it("reports a new meeting as pending and an unchanged one as unchanged", async () => {
      const raw = payload();
      const first = await sync(raw);
      expect(first.outcome).toBe("pending");
      await processMeeting(ctx, first.id!);
      analysis.start.mockClear();

      expect((await sync(raw)).outcome).toBe("unchanged");
      expect(analysis.start).not.toHaveBeenCalled();
    });

    it("gives an unmatched meeting another chance, in case the person was added since", async () => {
      const raw = payload({ calendar_invitees: [{ email: "new@example.test" }] });
      const { id } = await sync(raw);
      expect(await processMeeting(ctx, id!)).toBe("unmatched");

      const { data: member } = await a.client
        .from("team_members")
        .insert({ manager_id: a.userId, name: "New", email: "new@example.test" })
        .select("id")
        .single();
      expect((await sync(raw)).outcome).toBe("pending");
      expect(await processMeeting(ctx, id!)).toBe("matched");
      expect((await row("fathom_meetings", id!)).member_id).toBe(member!.id);
    });

    it("re-analyses, without touching the notes, when Fathom's summary was edited", async () => {
      const raw = payload();
      const { id } = await sync(raw);
      await processMeeting(ctx, id!);
      analysis.start.mockClear();

      const edited = { ...raw, default_summary: { markdown_formatted: "Edited recap" } };
      expect((await sync(edited)).outcome).toBe("refreshed");
      expect((await interactionOf(id!)).raw_json_notes).toBeNull();
      expect(analysis.start.mock.calls[0][1].allowEscalation).toBe(false);
      expect(extractPlainText(analysis.start.mock.calls[0][1].extraNotes)).toBe("Edited recap");
      expect((await sync(edited)).outcome).toBe("unchanged");
    });

    it("never replaces notes the manager has edited", async () => {
      const raw = payload();
      const { id } = await sync(raw);
      await processMeeting(ctx, id!);
      const notes = markdownToTiptapJson("Rewritten by me");
      await a.client
        .from("interactions")
        .update({ raw_json_notes: notes })
        .eq("id", (await interactionOf(id!)).id);

      await sync({ ...raw, default_summary: { markdown_formatted: "Edited recap" } });
      expect((await interactionOf(id!)).raw_json_notes).toEqual(notes);
    });

    it("does not bring back an interaction the manager deleted", async () => {
      const raw = payload();
      const { id } = await sync(raw);
      await processMeeting(ctx, id!);
      await a.client.from("interactions").delete().eq("id", (await interactionOf(id!)).id);

      const edited = { ...raw, default_summary: { markdown_formatted: "Edited recap" } };
      await sync(edited);
      expect(await processMeeting(ctx, id!)).toBe("skipped");
      expect((await row("fathom_meetings", id!)).interaction_id).toBeNull();
    });

    it("leaves a recent recording for the webhook until Fathom has finished it", async () => {
      const unfinished = payload({
        recording_start_time: new Date(Date.now() - 3_600_000).toISOString(),
        default_summary: null,
      });
      expect(await sync(unfinished)).toEqual({ id: null, outcome: "notReady" });
      // So the webhook is not mistaken for a repeat when it arrives complete.
      const finished = { ...unfinished, default_summary: { markdown_formatted: SUMMARY } };
      expect(await store(finished, "msg-late")).toBeTruthy();
    });

    it("accepts an old recording that never got a summary", async () => {
      expect((await sync(payload({ default_summary: null }))).outcome).toBe("pending");
    });

    const contentOf = async (id: string) => {
      const meeting = await row("fathom_meetings", id);
      const read = (column: string) => decryptText(meeting[column], ctx.encryptionKey);
      return {
        summary: read("summary_encrypted"),
        transcript: read("transcript_encrypted"),
        payload: read("payload_encrypted"),
      };
    };

    it.each([
      ["a processed", true],
      ["an unprocessed", false],
    ])("never replaces stored content of %s meeting with nothing", async (_label, processed) => {
      const raw = payload({ transcript: [{ speaker: null, text: "Hello", timestamp: null }] });
      const { id } = await sync(raw);
      if (processed) await processMeeting(ctx, id!);
      const before = await contentOf(id!);

      await sync({ ...raw, transcript: null, default_summary: null, action_items: null });
      expect(await contentOf(id!)).toEqual(before);
    });

    it("imports action items added later, without bringing back deleted ones", async () => {
      const raw = payload();
      const { id } = await sync(raw);
      await processMeeting(ctx, id!);
      const interactionId = (await interactionOf(id!)).id;
      await a.client
        .from("action_items")
        .delete()
        .match({ interaction_id: interactionId, description: "Book the room" });

      const result = await sync({
        ...raw,
        action_items: [...raw.action_items, { description: "New task", completed: false }],
      });
      expect(result.outcome).toBe("refreshed");
      const { data } = await ctx.supabase
        .from("action_items")
        .select("description")
        .eq("interaction_id", interactionId)
        .order("description");
      expect(data).toEqual([{ description: "New task" }, { description: "Send the doc" }]);
    });

    it("leaves an ignored meeting alone", async () => {
      const raw = payload();
      const { id } = await sync(raw);
      await ctx.supabase.from("fathom_meetings").update({ status: "ignored" }).eq("id", id!);
      expect((await sync(raw)).outcome).toBe("ignored");
      expect(await processMeeting(ctx, id!)).toBe("skipped");
    });

    it("can skip meetings it has never seen", async () => {
      const raw = payload();
      expect(
        await syncMeeting(ctx, parseFathomMeeting(raw)!, raw, { onlyExisting: true }),
      ).toEqual({ id: null, outcome: "ignored" });
    });

    it("stops if the stored content was encrypted with a different key", async () => {
      const id = await store(payload());
      await ctx.supabase
        .from("fathom_meetings")
        .update({ summary_encrypted: encryptText("x", randomBytes(32)) })
        .eq("id", id);
      await expect(processMeeting(ctx, id)).rejects.toThrow();
    });
  });
});
