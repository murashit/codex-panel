// Send distinct prompts, then reconcile live items with late snapshots. Compare each displayed prompt with
// its own captured references after reconnection.
import type { Observation } from "@tanstack/oracles";
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "A reconnect preserves distinct submissions, their note references, their order and streamed text through late history and completion. After reopening a completed turn, a follow-up still appears as steering in its work details even if the initial question is missing; the initial question alone is not steering.",
  authority: "docs/design.md: keep conversation items recognizable as they move from a live response into history; PRs #386 and #387.",
  limits:
    "Two equal-text submissions, separate item receipts and completion summaries, partial then complete history on reconnect, the same dialogue opened in another conversation, and a fresh panel with only one of the two submissions visible in completed history.",
};

export type ReferenceReplay =
  | "only the initial prompt is confirmed before disconnect"
  | "only the follow-up is confirmed before disconnect"
  | "both confirmed before partial history"
  | "live item start confirms the follow-up"
  | "live item completion confirms the follow-up"
  | "disconnect before completion";

export type History =
  | ReferenceReplay
  | { announceFirst: boolean; firstReceipt: "history" | "ack"; firstSettlement: "refresh" | "completion" };

export function expectedTrace(history: History): Observation[] {
  if (typeof history === "string")
    return [
      {
        checkpoint: "before reconnect",
        value:
          history === "only the initial prompt is confirmed before disconnect"
            ? [["First/Target.md"]]
            : [["First/Target.md"], ["Second/Target.md"]],
      },
      {
        checkpoint: "after reading a partial history",
        value: history === "only the follow-up is confirmed before disconnect" ? [["Second/Target.md"]] : [["First/Target.md"]],
      },
      ...(history.startsWith("live ") ? [{ checkpoint: "live confirmation", value: [["First/Target.md"], ["Second/Target.md"]] }] : []),
      { checkpoint: "after opening the conversation again", value: [["First/Target.md"], ["Second/Target.md"]] },
      { checkpoint: "matching text in another conversation", value: [[], []] },
      ...(history === "only the initial prompt is confirmed before disconnect" ||
      history === "only the follow-up is confirmed before disconnect"
        ? [
            {
              checkpoint: "steering in reopened work details",
              value: history === "only the follow-up is confirmed before disconnect" ? ["Inspect [[Target]]"] : [],
            },
          ]
        : []),
    ];
  const { firstReceipt, firstSettlement } = history;
  // Readers see speakers, text and attached notes. Receipt and provisional-row IDs are
  // evidence used by reconciliation, not additional things the transcript must display.
  const question = (files: string[]) => ({ speaker: "user", text: "Repeat", files });
  const answer = (text: string) => ({ speaker: "assistant", text, files: [] });
  const submitted = question(["Projects/Design.md"]);
  const archived = [question([]), submitted, answer("Summary")];
  const streamed = (text: string) => [...archived, answer(text)];
  return [
    { checkpoint: "submitted", value: [submitted] },
    { checkpoint: "first receipt", value: firstReceipt === "history" ? archived : [submitted] },
    { checkpoint: "both receipts", value: archived },
    { checkpoint: "streaming", value: streamed("A") },
    { checkpoint: "disconnected", value: streamed("A") },
    { checkpoint: "restored", value: true },
    { checkpoint: "older page available on restore", value: true },
    { checkpoint: "obsolete read", value: { rows: streamed("A"), loading: true } },
    { checkpoint: "first settlement", value: { rows: streamed("AB"), active: firstSettlement === "refresh" ? "turn" : null } },
    { checkpoint: "settled", value: { rows: streamed("AB"), active: null } },
    { checkpoint: "older page after reconnect", value: [answer("Earlier answer"), ...streamed("AB")] },
  ];
}

export const definition = {
  id: "conversation.reconnect",
  law,
  histories: [
    ...[false, true].flatMap((announceFirst) =>
      (["history", "ack"] as const).flatMap((firstReceipt) =>
        (["refresh", "completion"] as const).map((firstSettlement) => ({ announceFirst, firstReceipt, firstSettlement })),
      ),
    ),
    "only the initial prompt is confirmed before disconnect" as const,
    "only the follow-up is confirmed before disconnect" as const,
    "both confirmed before partial history" as const,
    "disconnect before completion" as const,
    "live item start confirms the follow-up" as const,
    "live item completion confirms the follow-up" as const,
  ],
  label: (history: History) =>
    typeof history === "string"
      ? history
      : `${history.firstReceipt} then ${history.firstSettlement}, start notification ${history.announceFirst ? "first" : "late"}`,
  model: expectedTrace,
  check: (_history, observed, expected) => differs("reconnect trace", "continuity", observed, expected) ?? pass,
  calibrations: [
    {
      name: "the first visible response-time follow-up is mistaken for the opening question",
      law: "continuity",
      history: { enumerated: 9 },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "steering in reopened work details" ? { ...entry, value: [] } : entry)),
    },
    {
      name: "equal-text submissions incorrectly coalesced",
      law: "continuity",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "both receipts" && Array.isArray(entry.value) ? { ...entry, value: entry.value.slice(1) } : entry,
        ),
    },
    {
      name: "submitted prompt loses its note reference on canonical acknowledgement",
      law: "continuity",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "both receipts" && Array.isArray(entry.value)
            ? { ...entry, value: entry.value.map((row) => ({ ...row, files: [] })) }
            : entry,
        ),
    },
  ],
} satisfies OracleDefinition<History>;
