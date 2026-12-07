import type { Observation } from "@tanstack/oracles";
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export type History = { firstReceipt: "history" | "ack"; firstSettlement: "refresh" | "completion" };

export function expectedTrace({ firstReceipt, firstSettlement }: History): Observation[] {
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
    { checkpoint: "obsolete read", value: { rows: streamed("A"), loading: true } },
    { checkpoint: "first settlement", value: { rows: streamed("AB"), active: firstSettlement === "refresh" ? "turn" : null } },
    { checkpoint: "settled", value: { rows: streamed("AB"), active: null } },
  ];
}

export const definition = {
  id: "conversation.reconnect",
  law: {
    statement:
      "A reconnect preserves distinct submissions, their note references, canonical identities and streamed text through late history and completion.",
    authority: "docs/design.md: keep conversation items recognizable as they move from a live response into history; PRs #386 and #387.",
    limits: "One reconnect, two equal-text submissions, both receipt orders and both settlement orders.",
  },
  histories: [
    { firstReceipt: "history", firstSettlement: "refresh" },
    { firstReceipt: "history", firstSettlement: "completion" },
    { firstReceipt: "ack", firstSettlement: "refresh" },
    { firstReceipt: "ack", firstSettlement: "completion" },
  ],
  label: ({ firstReceipt, firstSettlement }: History) => `${firstReceipt} then ${firstSettlement}`,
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
