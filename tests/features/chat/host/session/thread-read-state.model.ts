// Read and acknowledge by revision. An older response cannot mark newer activity as read, including when
// the thread ID has stayed the same.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "Background activity stays unread on the server until the panel is foregrounded. Only acknowledgement of the newest revision marks it read.",
  authority: "Read receipt state contract",
  limits: "A background notification, panel activation and two stale completions, including an unread later notification.",
};

export function expectedHistory(unread: boolean) {
  return [
    { checkpoint: "read", value: { revision: "newer", unread: true } },
    { checkpoint: "background acknowledgements", value: [] },
    { checkpoint: "foreground acknowledgements", value: ["newer"] },
    { checkpoint: "ack", value: { revision: "newest", unread } },
    { checkpoint: "latest receipt", value: { revision: "newest", unread: false } },
  ];
}

export const definition = {
  id: "receipts.revision-ownership",
  law,
  histories: [false, true],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "receipts.revision-ownership", trace, expected) ?? pass,
  calibrations: [
    {
      name: "background panel marks unread activity as read on the server",
      law: "receipts.revision-ownership",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "background acknowledgements" ? { ...entry, value: ["newer"] } : entry)),
    },
    {
      name: "stale acknowledgement replaces the newer receipt",
      law: "receipts.revision-ownership",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((entry) => (entry.checkpoint === "ack" ? { ...entry, value: { revision: "old-ack", unread: false } } : entry)),
    },
    {
      name: "latest unread receipt stays unread after acknowledgement",
      law: "receipts.revision-ownership",
      history: { enumerated: 1 },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "latest receipt" ? { ...entry, value: { revision: "newest", unread: true } } : entry)),
    },
  ],
} satisfies OracleDefinition<boolean>;
