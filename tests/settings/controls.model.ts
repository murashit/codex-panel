import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../support/oracle-definition";

export function expectedHistory() {
  return [
    { checkpoint: "editing", value: [" draft ", []] },
    { checkpoint: "commit", value: ["draft", ["draft"]] },
    { checkpoint: "retired", value: ["draft"] },
  ];
}

export const definition = {
  id: "settings.focused-input",
  law: {
    statement: "A focused native input preserves the unsaved draft across external changes; unmount releases its commit listeners.",
    authority: "Settings editing contract",
    limits: "Both blur and Enter commit; IME composition and stale events after unmount.",
  },
  histories: ["blur", "enter"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "settings.focused-input", trace, expected) ?? pass,
  calibrations: [
    {
      name: "external update replaces focused draft",
      law: "settings.focused-input",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v) => (v.checkpoint === "editing" ? { ...v, value: ["external", []] } : v)),
    },
  ],
} satisfies OracleDefinition;
