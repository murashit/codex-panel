import type { Observation } from "@tanstack/oracles";
export type History = { firstReceipt: "history" | "ack"; firstSettlement: "refresh" | "completion" };

export function expectedTrace({ firstReceipt, firstSettlement }: History): Observation[] {
  const row = (id: string, text: string, turn: string | null, client: string | null = null) => ({
    id,
    text,
    turn,
    client,
    role: client ? "user" : "assistant",
    copy: client ? text : null,
    files: [],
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
