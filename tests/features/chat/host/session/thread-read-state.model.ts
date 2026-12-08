// Read and acknowledge by revision. An older response cannot mark newer activity as read, including when
// the thread ID has stayed the same.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement: "Older reads and acknowledgements preserve the newest receipt. A successful acknowledgement of that revision marks it read.",
  authority: "Read receipt state contract",
  limits: "Two notifications and two stale completions, including an unread later notification.",
};

export function expectedHistory(unread: boolean) {
  return [
    { checkpoint: "read", value: { revision: "newer", unread: true } },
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
