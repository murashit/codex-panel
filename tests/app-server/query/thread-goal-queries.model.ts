// A goal notification arrives while a read is outstanding. The older read has no newer information, whether
// it returns a value or fails.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement: "A goal notification is authoritative over an already pending read, including a rejected read.",
  authority: "Thread goal query public subscription contract",
  limits: "Update or clear, then late success or failure.",
};

export function expectedHistory({ notification }: { notification: string; staleRead: string }) {
  const value =
    notification === "updated"
      ? { threadId: "thread", objective: "Current notification", status: "active", tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0 }
      : null;
  return [
    { checkpoint: "neighbor read", value: "Neighboring conversation" },
    { checkpoint: "settled", value: [value, [value, null]] },
    {
      checkpoint: "goal changes before closing",
      value: [notification === "updated" ? "Current notification" : "no goal", notification === "updated" ? "cleared" : "no goal"],
    },
  ];
}

export const definition = {
  id: "goals.cache-notification",
  law,
  histories: ["updated", "cleared"].flatMap((notification) => ["resolves", "rejects"].map((staleRead) => ({ notification, staleRead }))),
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "goals.cache-notification", trace, expected) ?? pass,
  calibrations: [
    {
      name: "late read resurrects prior goal",
      law: "goals.cache-notification",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "settled", value: ["obsolete", null] }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
