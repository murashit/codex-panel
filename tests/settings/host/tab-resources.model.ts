import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "A pending hook write remains busy across reopening. A failed write reports to an open view of its own environment, never a hidden view or a replacement; it cannot settle a different environment’s pending write.",
  authority:
    "[Lists and preferences](design.md#lists-and-preferences). Reopening the same environment shows a pending hook write. A new environment can have its own independent write.",
  limits: "Hidden or reopened view with or without resource replacement.",
};

type History = { reopened: boolean; replaced: boolean };
export function expectedHistory(history: History) {
  const { reopened, replaced } = history;
  return [
    { checkpoint: "pending", value: replaced ? "idle" : "loading" },
    { checkpoint: "settled", value: [reopened && !replaced ? [true] : [], reopened && replaced ? "loading" : "idle"] },
    ...(reopened && replaced ? [{ checkpoint: "new write settled", value: "idle" }] : []),
  ];
}

export const definition = {
  id: "settings.hook-view",
  law,
  histories: [true, false].flatMap((reopened) => [true, false].map((replaced) => ({ reopened, replaced }))),
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "settings.hook-view", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired hook write notifies replacement",
      law: "settings.hook-view",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "settled", value: [[true], "idle"] }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
