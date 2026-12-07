import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedHistory({ notification }: { notification: string; staleRead: string }) {
  const value =
    notification === "updated"
      ? { threadId: "thread", objective: "Current notification", status: "active", tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0 }
      : null;
  return [{ checkpoint: "settled", value: [value, [value, null]] }];
}

export const definition = {
  id: "goals.cache-notification",
  law: {
    statement: "A goal notification is authoritative over an already pending read, including a rejected read.",
    authority: "Thread goal query public subscription contract",
    limits: "Update or clear, then late success or failure.",
  },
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
