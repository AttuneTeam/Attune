import { streamText, tool, stepCountIs, generateObject } from "ai";
import { openai } from "@ai-sdk/openai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { errorLabel } from "@/lib/errors";
import type { Json } from "@/lib/supabase/types";
import { combineNotes } from "./combine-notes";
import { embedInteraction } from "./embeddings";
import { markdownToTiptapJson, type TiptapDoc } from "./markdownToTiptap";
import { foldPersona } from "./member-persona";
import {
  extractPlainText,
  formatTeamValues,
  formatOrgContext,
  PROCESS_INTERACTION_SYSTEM,
  SUMMARIZE_SYSTEM,
  COACHING_SYSTEM,
  MANAGER_READ_SYSTEM,
  COACHING_NUDGES_SYSTEM,
} from "./prompts";

type Member = {
  id: string;
  name: string;
  level: string | null;
  role_description: string | null;
  team_id: string | null;
};

type InteractionRow = {
  id: string;
  raw_json_notes: Json | null;
  manager_id: string;
  participant_id: string;
  organization_id: string;
  team_members: Member | null;
};

type RecentInteraction = {
  scheduled_at: string;
  ai_summary: string | null;
  key_themes: string[] | null;
  sentiment_score: number | null;
};

type AnalysisOptions = {
  interactionId: string;
  managerId: string;
  /** Private to the manager: analysed with the saved notes, but never saved or searchable. */
  extraNotes?: TiptapDoc;
  /** Off for old meetings, where a "check in soon" reminder makes no sense. */
  allowEscalation?: boolean;
};

const average = (scores: number[]) =>
  scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;

/**
 * Runs the interaction agent: summary, coaching questions, sentiment check and,
 * when warranted, an escalation reminder. Then refreshes the manager read,
 * nudges and persona in the background.
 *
 * The "Process" button streams `result` to the browser. Callers without a
 * browser call `settle()`, which resolves once everything has been written.
 *
 * `supabase` may be a service-role client, so ownership is checked here and
 * every insert names its organisation instead of relying on column defaults.
 */
export async function startInteractionAnalysis(
  supabase: SupabaseClient,
  { interactionId, managerId, extraNotes, allowEscalation = true }: AnalysisOptions,
) {
  const { data } = await supabase
    .from("interactions")
    .select(
      `id, raw_json_notes, manager_id, participant_id, organization_id,
       team_members (id, name, level, role_description, team_id)`,
    )
    .eq("id", interactionId)
    .single();
  const interaction = data as unknown as InteractionRow | null;

  if (!interaction || interaction.manager_id !== managerId)
    return { status: "not_found" as const };

  const notes = combineNotes(interaction.raw_json_notes, extraNotes);
  const notesText = extractPlainText(notes);
  const wordCount = notesText ? notesText.trim().split(/\s+/).length : 0;
  if (!notesText || wordCount < 30) return { status: "skipped" as const };

  const organizationId = interaction.organization_id;
  const member = interaction.team_members;
  const memberId = member?.id ?? "";
  const memberName = member?.name ?? "this person";

  // Pre-fetch shared context needed by multiple tools
  const [{ data: teamValues }, { data: orgContext }, { data: pastInteractions }] =
    await Promise.all([
      member?.team_id
        ? supabase
            .from("team_values")
            .select("name, description, keywords")
            .eq("team_id", member.team_id)
        : Promise.resolve({ data: [] }),
      supabase
        .from("org_context")
        .select("*")
        .eq("manager_id", managerId)
        .eq("organization_id", organizationId)
        .single(),
      supabase
        .from("interactions")
        .select("ai_summary, scheduled_at")
        .eq("participant_id", memberId)
        .neq("id", interactionId)
        .not("ai_summary", "is", null)
        .order("scheduled_at", { ascending: false })
        .limit(3),
    ]);

  const valuesBlock = formatTeamValues(teamValues ?? []);
  const orgContextBlock = formatOrgContext(orgContext ?? null);

  let summarised = false;
  const background: Promise<void>[] = [];
  const runInBackground = (label: string, work: () => Promise<void>) => {
    background.push(
      work().catch((e) =>
        console.error(`${label} failed for interaction ${interactionId}:`, errorLabel(e)),
      ),
    );
  };

  const tools = {
    summarize_interaction: tool({
      description:
        "Generate a summary, sentiment score (-1 to 1), and up to 4 key themes from the interaction notes. Always call this first.",
      inputSchema: z.object({}),
      execute: async () => {
        const { object } = await generateObject({
          model: openai("gpt-5.4"),
          system: SUMMARIZE_SYSTEM,
          prompt: [valuesBlock, `Meeting notes:\n\n${notesText}`].filter(Boolean).join("\n\n"),
          schema: z.object({
            summary: z.string(),
            sentiment: z.number().min(-1).max(1),
            keyThemes: z
              .array(z.string())
              .max(4)
              .describe(
                "Up to 4 key themes. Each must be a single short phrase with no commas.",
              ),
          }),
        });
        const { error } = await supabase
          .from("interactions")
          .update({
            ai_summary: object.summary,
            sentiment_score: object.sentiment,
            key_themes: object.keyThemes,
          })
          .eq("id", interactionId);
        if (error) throw new Error("Could not save the interaction summary");
        summarised = true;
        // Search is shared with the organisation, so it gets the analysis of
        // any extra notes rather than the notes themselves.
        const searchable = combineNotes(
          interaction.raw_json_notes,
          extraNotes && markdownToTiptapJson(object.summary),
        );
        runInBackground("Embedding", () =>
          embedInteraction(interactionId, searchable, { supabase, organizationId }),
        );
        return object;
      },
    }),

    generate_coaching_questions: tool({
      description:
        "Generate 3–5 coaching questions to help the manager have more effective future conversations with this person.",
      inputSchema: z.object({}),
      execute: async () => {
        const contextParts = [
          orgContextBlock,
          valuesBlock,
          `Team member: ${memberName} (${member?.level ?? "unknown level"})`,
          member?.role_description ? `Role: ${member.role_description}` : null,
          `\nCurrent interaction notes:\n${notesText}`,
          pastInteractions && pastInteractions.length > 0
            ? `\nRecent interaction context:\n${(pastInteractions as Pick<RecentInteraction, "ai_summary">[]).map((m, i) => `${i + 1}. ${m.ai_summary ?? "(no summary)"}`).join("\n")}`
            : null,
        ]
          .filter(Boolean)
          .join("\n");
        const { object } = await generateObject({
          model: openai("gpt-4o"),
          system: COACHING_SYSTEM,
          prompt: contextParts,
          schema: z.object({
            questions: z.array(z.string()).min(3).max(5),
          }),
        });
        return { questions: object.questions };
      },
    }),

    check_sentiment_history: tool({
      description:
        "Retrieve the recent sentiment history for this team member to identify patterns across interactions.",
      inputSchema: z.object({}),
      execute: async () => {
        const { data: recent } = await supabase
          .from("interactions")
          .select("sentiment_score, scheduled_at")
          .eq("participant_id", memberId)
          .not("sentiment_score", "is", null)
          .order("scheduled_at", { ascending: false })
          .limit(6);

        const scores = ((recent ?? []) as Array<{ sentiment_score: number }>).map(
          (r) => r.sentiment_score,
        );
        let consecutiveNegative = 0;
        for (const score of scores) {
          if (score < -0.2) consecutiveNegative++;
          else break;
        }
        const avg = average(scores);

        return {
          recentScores: scores,
          consecutiveNegativeCount: consecutiveNegative,
          averageSentiment: avg !== null ? parseFloat(avg.toFixed(2)) : null,
          interactionCount: scores.length,
        };
      },
    }),
  };

  const escalationTool = {
    create_escalation_reminder: tool({
      description:
        "Create a high-priority reminder in the manager's daily briefing when a concerning sentiment pattern warrants proactive follow-up.",
      inputSchema: z.object({
        reason: z.string().describe("Clear explanation of why this escalation is needed"),
        daysUntilDue: z
          .number()
          .min(1)
          .max(14)
          .describe("How many days from now until this should be actioned"),
      }),
      execute: async ({ reason, daysUntilDue }) => {
        const dueDate = new Date();
        dueDate.setDate(dueDate.getDate() + daysUntilDue);
        const { error } = await supabase.from("personal_items").insert({
          user_id: managerId,
          organization_id: organizationId,
          type: "reminder",
          content: `Check in with ${memberName} — ${reason}`,
          due_date: dueDate.toISOString(),
          status: "open",
        });
        if (error) throw new Error("Could not save the reminder");
        return {
          created: true,
          dueDate: dueDate.toISOString().slice(0, 10),
        };
      },
    }),
  };

  async function refreshManagerRead() {
    const { data: recentData } = await supabase
      .from("interactions")
      .select("scheduled_at, ai_summary, key_themes, sentiment_score")
      .eq("participant_id", memberId)
      .not("ai_summary", "is", null)
      .order("scheduled_at", { ascending: false })
      .limit(5);
    const recent = (recentData ?? []) as RecentInteraction[];
    if (recent.length === 0) return;

    const lines = recent
      .map((r, i) => {
        const date = r.scheduled_at.slice(0, 10);
        const themes = (r.key_themes ?? []).join(", ");
        const score =
          r.sentiment_score !== null ? ` (sentiment: ${r.sentiment_score.toFixed(2)})` : "";
        return `[${i + 1}] ${date}${score}: ${r.ai_summary}${themes ? `\nThemes: ${themes}` : ""}`;
      })
      .join("\n\n");

    const { object: readObject } = await generateObject({
      model: openai("gpt-5.4"),
      system: MANAGER_READ_SYSTEM,
      prompt: `Team member: ${memberName}\n\nRecent interaction summaries:\n\n${lines}`,
      schema: z.object({
        bullets: z.array(z.string()).min(3).max(5),
      }),
    });

    await supabase
      .from("team_members")
      .update({
        manager_read: readObject.bullets,
        manager_read_updated_at: new Date().toISOString(),
      })
      .eq("id", memberId);

    const scores = recent.map((r) => r.sentiment_score).filter((s): s is number => s !== null);
    const rAvg = average(scores.slice(0, 3));
    const pAvg = average(scores.slice(3, 6));
    const trend =
      rAvg !== null && pAvg !== null
        ? rAvg > pAvg + 0.2
          ? "improving"
          : rAvg < pAvg - 0.2
            ? "declining"
            : "stable"
        : "unknown";

    const { object: nudgesObject } = await generateObject({
      model: openai("gpt-5.4"),
      system: COACHING_NUDGES_SYSTEM,
      prompt: [
        `Team member: ${memberName}${member?.level ? ` (${member.level})` : ""}`,
        `Manager read:\n${readObject.bullets.map((b) => `• ${b}`).join("\n")}`,
        `Sentiment signals:`,
        `- Recent avg: ${rAvg !== null ? rAvg.toFixed(2) : "no data"}`,
        `- Trend: ${trend}`,
      ].join("\n"),
      schema: z.object({
        nudges: z
          .array(
            z.object({
              text: z.string(),
              theme: z.enum(["ask", "check-in", "challenge", "reinforce", "unblock"]),
            }),
          )
          .min(2)
          .max(3),
      }),
    });

    await supabase
      .from("team_members")
      .update({
        coaching_nudges: nudgesObject.nudges,
        coaching_nudges_updated_at: new Date().toISOString(),
      })
      .eq("id", memberId);
  }

  const result = streamText({
    model: openai("gpt-4o"),
    system: PROCESS_INTERACTION_SYSTEM,
    prompt: `Process this interaction with ${memberName}.\n\nNotes:\n${notesText}`,
    stopWhen: stepCountIs(8),
    tools: allowEscalation ? { ...tools, ...escalationTool } : tools,
    onError: ({ error }) => {
      console.error(`Analysis failed for interaction ${interactionId}:`, errorLabel(error));
    },
    onFinish: () => {
      if (!summarised || !memberId) return;
      // Not awaited: that would hold the browser's stream open until it finished.
      runInBackground("Follow-up", async () => {
        try {
          await refreshManagerRead();
        } catch (e) {
          console.error(`Manager read failed for interaction ${interactionId}:`, errorLabel(e));
        }
        // Fold this interaction into the member's persona. The no-op gate
        // (changed: false) means most interactions write nothing, and
        // re-processing is safe. Separate from the manager read above so that
        // neither can break the other.
        await foldPersona(supabase, {
          memberId,
          memberName,
          memberLevel: member?.level,
          managerId,
          organizationId,
          interactionId,
        });
      });
    },
  });

  return {
    status: "started" as const,
    result,
    /** Rejects if the summary was not saved, so the caller knows to retry. */
    async settle() {
      await result.consumeStream();
      await Promise.all(background);
      if (!summarised) throw new Error("Interaction analysis did not complete");
    },
  };
}
