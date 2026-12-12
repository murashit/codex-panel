import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../support/oracle-definition";

interface History {
  action: "restore" | "delete";
  reverse: boolean;
}

export const definition = {
  id: "settings.archive-row-identity",
  law: {
    statement:
      "Same-named archived conversations remain distinguishable by ID. Restoring or confirming deletion affects only the chosen conversation, regardless of row order.",
    authority:
      "Show two [archived conversations](../README.md#manage-conversations) with the same name in either order. Only the chosen ID can be restored or deleted.",
    limits: "Two rows with identical names, timestamps and ID prefixes. No required abbreviation, date format or sort order.",
  },
  histories: (["restore", "delete"] as const).flatMap((action) => [false, true].map((reverse) => ({ action, reverse }))),
  model: ({ action }: History) => [
    { checkpoint: "identifiable row", value: true },
    ...(action === "delete" ? [{ checkpoint: "confirmation", value: { identifiable: true, requests: [] } }] : []),
    { checkpoint: "action", value: [[action, "chosen"]] },
  ],
  check: (_, trace, expected) => differs("archive action", "identity", trace, expected) ?? pass,
  calibrations: [
    {
      name: "the adjacent namesake receives the action",
      law: "identity",
      history: { enumerated: 0 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "action" ? { ...entry, value: [["restore", "neighbor"]] } : entry)),
    },
  ],
} satisfies OracleDefinition<History>;
