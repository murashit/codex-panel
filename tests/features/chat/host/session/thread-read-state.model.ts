import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory(revision: string) {
  return [
    { checkpoint: "read", value: { revision: "newer", unread: true } },
    { checkpoint: "updates", value: 3 },
    { checkpoint: "ack", value: { revision, unread: false } },
  ];
}

export const definition = {
  id: "receipts.revision-ownership",
  law: {
    statement: "A newer receipt wins over captured metadata reads and read acknowledgements.",
    authority: "Read receipt state contract",
    limits: "Two notifications and two stale completions, including an unread later notification.",
  },
  histories: ["newest", "other-revision"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "receipts.revision-ownership", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale receipt restores unread state",
      law: "receipts.revision-ownership",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, -1), { checkpoint: "ack", value: { revision: "old-ack", unread: false } }],
    },
  ],
} satisfies OracleDefinition<string>;
