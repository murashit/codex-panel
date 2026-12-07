import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedHistory({ reopened, replaced }: { reopened: boolean; replaced: boolean }) {
  return [
    { checkpoint: "pending", value: replaced ? "idle" : "loading" },
    { checkpoint: "settled", value: [reopened && !replaced ? [["Could not trust hook: write failed"]] : [], "idle"] },
  ];
}

export const definition = {
  id: "settings.hook-view",
  law: {
    statement: "A pending hook write notifies only a reopened view of the same resource generation.",
    authority: "Settings view and execution context lifetimes",
    limits: "Hidden or reopened view with or without resource replacement.",
  },
  histories: [true, false].flatMap((reopened) => [true, false].map((replaced) => ({ reopened, replaced }))),
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "settings.hook-view", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired hook write notifies replacement",
      law: "settings.hook-view",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "settled", value: [[["Could not trust hook: write failed"]], "idle"] }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
