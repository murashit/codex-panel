import type { Observation } from "@tanstack/oracles";
export type History = { firstReceipt: "history" | "ack"; firstSettlement: "refresh" | "completion" };

export function expectedTrace({ firstReceipt, firstSettlement }: History): Observation[] {
  const local = ["local-user-1", "Repeat", null];
  const earlier = ["previous", "Repeat", "previous-turn"];
  const archived = [earlier, ["server", "Repeat", "turn"], ["summary", "Summary", "turn"]];
  const streamed = (text: string) => [...archived, ["answer", text, "turn"]];
  const canonical = [
    { id: "server", text: "Repeat", kind: "dialogue", role: "user", dialogueKind: "user", clientId: "send", turnId: "turn" },
    {
      id: "summary",
      text: "Summary",
      kind: "dialogue",
      role: "assistant",
      dialogueKind: "assistantResponse",
      dialogueState: "completed",
      turnId: "turn",
    },
  ];
  const acknowledged = {
    id: "local-user-1",
    text: "Repeat",
    kind: "dialogue",
    role: "user",
    dialogueKind: "user",
    clientId: "send",
    turnId: "turn",
    copyText: "Repeat",
    provenance: { source: "localUser", channel: "optimistic", interaction: "prompt", sourceId: "send" },
  };
  return [
    { checkpoint: "submitted", value: [local] },
    { checkpoint: "first receipt", value: firstReceipt === "history" ? archived : [["local-user-1", "Repeat", "turn"]] },
    { checkpoint: "active segment", value: firstReceipt === "history" ? canonical : [acknowledged] },
    { checkpoint: "both receipts", value: [earlier, ...canonical] },
    { checkpoint: "streaming", value: streamed("A") },
    { checkpoint: "disconnected", value: streamed("A") },
    { checkpoint: "restored", value: true },
    { checkpoint: "obsolete read", value: { rows: streamed("A"), loading: true } },
    { checkpoint: "first settlement", value: { rows: streamed("AB"), active: firstSettlement === "refresh" ? "turn" : null } },
    { checkpoint: "settled", value: { rows: streamed("AB"), active: null } },
  ];
}
