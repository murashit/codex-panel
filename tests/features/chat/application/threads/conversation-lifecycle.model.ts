// Send distinct prompts, then reconcile live items with late snapshots. Compare each displayed prompt with
// its own captured references after reconnection.
import type { Observation } from "@tanstack/oracles";
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "A reconnect preserves distinct submissions, their note references, canonical identities and streamed text through late history and completion.",
  authority: "docs/design.md: keep conversation items recognizable as they move from a live response into history; PRs #386 and #387.",
  limits:
    "Two equal-text submissions, late receipts and completion, partial then complete history on reconnect, and the same dialogue opened in another conversation.",
};

export type ReferenceReplay =
  | "completion shows the original prompt"
  | "completion shows the follow-up"
  | "both confirmed before partial history"
  | "live item confirms the follow-up"
  | "live completion confirms the follow-up"
  | "disconnect before completion";

export type History =
  | ReferenceReplay
  | { announceFirst: boolean; firstReceipt: "history" | "ack"; firstSettlement: "refresh" | "completion" };

export function expectedTrace(history: History): Observation[] {
  if (typeof history === "string")
    return [
      {
        checkpoint: "before reconnect",
        value: history === "completion shows the original prompt" ? [["First/Target.md"]] : [["First/Target.md"], ["Second/Target.md"]],
      },
      {
        checkpoint: "after reading a partial history",
        value: history === "completion shows the follow-up" ? [["Second/Target.md"]] : [["First/Target.md"]],
      },
      ...(history.startsWith("live ") ? [{ checkpoint: "live confirmation", value: [["First/Target.md"], ["Second/Target.md"]] }] : []),
      { checkpoint: "after opening the conversation again", value: [["First/Target.md"], ["Second/Target.md"]] },
      { checkpoint: "matching text in another conversation", value: [[], []] },
    ];
  const { firstReceipt, firstSettlement } = history;
  const row = (id: string, text: string, turn: string | null, client: string | null = null) => ({
    id,
    text,
    turn,
    client,
    role: client ? "user" : "assistant",
    copy: client ? text : null,
    files: client === "send" ? [{ name: "Design", path: "Projects/Design.md" }] : [],
    attachments: [],
  });
  const local = row("local-user-1", "Repeat", null, "send");
  const earlier = row("previous", "Repeat", "previous-turn", "prior");
  const archived = [earlier, row("server", "Repeat", "turn", "send"), row("summary", "Summary", "turn")];
  const streamed = (text: string) => [...archived, row("answer", text, "turn")];
  return [
    { checkpoint: "submitted", value: [local] },
    { checkpoint: "first receipt", value: firstReceipt === "history" ? archived : [{ ...local, turn: "turn" }] },
    { checkpoint: "both receipts", value: archived },
    { checkpoint: "streaming", value: streamed("A") },
    { checkpoint: "disconnected", value: streamed("A") },
    { checkpoint: "restored", value: true },
    { checkpoint: "older page available on restore", value: true },
    { checkpoint: "obsolete read", value: { rows: streamed("A"), loading: true } },
    { checkpoint: "first settlement", value: { rows: streamed("AB"), active: firstSettlement === "refresh" ? "turn" : null } },
    { checkpoint: "settled", value: { rows: streamed("AB"), active: null } },
    { checkpoint: "older page after reconnect", value: ["old-answer", ...streamed("AB").map((row) => row.id)] },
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
    "completion shows the original prompt" as const,
    "completion shows the follow-up" as const,
    "both confirmed before partial history" as const,
    "disconnect before completion" as const,
    "live item confirms the follow-up" as const,
    "live completion confirms the follow-up" as const,
  ],
  label: (history: History) =>
    typeof history === "string"
      ? history
      : `${history.firstReceipt} then ${history.firstSettlement}, start notification ${history.announceFirst ? "first" : "late"}`,
  model: expectedTrace,
  check: (_history, observed, expected) => differs("reconnect trace", "continuity", observed, expected) ?? pass,
  calibrations: [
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
            ? { ...entry, value: entry.value.map((row) => (row.client === "send" ? { ...row, files: [] } : row)) }
            : entry,
        ),
    },
  ],
} satisfies OracleDefinition<History>;
