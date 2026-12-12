import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "A failed goal read reports its cause until a notification updates or clears the goal. A read that settles after the notification cannot overwrite it.",
  authority:
    "[Which state wins](design.md#which-state-wins). A goal cleared by notification stays cleared even if a pending read returns the old objective.",
  limits: "Update or clear around a failed read, or before a successful late read.",
};

export function expectedHistory({ notification, read }: { notification: string; read: string }) {
  const value =
    notification === "updated"
      ? { threadId: "thread", objective: "Current notification", status: "active", tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0 }
      : null;
  return [
    ...(read === "fails first" ? [{ checkpoint: "read failed before notification", value: [null, "goal unavailable"] }] : []),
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
  histories: ["updated", "cleared"].flatMap((notification) =>
    ["resolves late", "fails late", "fails first"].map((read) => ({ notification, read })),
  ),
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "goals.cache-notification", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a failed goal read appears to mean there is no goal",
      law: "goals.cache-notification",
      history: { enumerated: 2 },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "read failed before notification" ? { ...entry, value: [null, null] } : entry)),
    },
    {
      name: "late read resurrects prior goal",
      law: "goals.cache-notification",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "settled", value: ["obsolete", null] }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
