// Close and reopen the hook view during a write. A view may receive that completion only if it represents
// the same resource generation.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "A pending hook write reports to a reopened view of the same environment. If refreshing hooks fails, the last hook list stays visible while other settings sections update. Retrying shows the current hooks.",
  authority: "Settings view and execution context lifetimes",
  limits: "Hidden or reopened view with or without resource replacement.",
};

type History = { reopened: boolean; replaced: boolean } | { refresh: true };
export function expectedHistory(history: History) {
  if ("refresh" in history)
    return [
      { checkpoint: "first visit", value: ["first hook", "first-model", "first archive"] },
      { checkpoint: "hook refresh failed", value: ["first hook", "next-model", "next archive", true] },
      { checkpoint: "retry", value: ["next hook", "next-model", "next archive", "idle"] },
    ];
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
  histories: [...[true, false].flatMap((reopened) => [true, false].map((replaced) => ({ reopened, replaced }))), { refresh: true }],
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
