import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

export function expectedHistory() {
  return [
    { checkpoint: "retired", value: true },
    { checkpoint: "editors", value: [false, "editing", "My unsaved title"] },
  ];
}

export const definition = {
  id: "title.editor-generation",
  law: {
    statement: "Archiving retires only that row, and its late generation cannot replace a live editor.",
    authority: "Thread list editor ownership",
    limits: "Late generated success or rejection.",
  },
  histories: [true, false],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "title.editor-generation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "archived editor resurrected",
      law: "title.editor-generation",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "editors", value: [true, "editing", "My unsaved title"] }],
    },
  ],
} satisfies OracleDefinition;
