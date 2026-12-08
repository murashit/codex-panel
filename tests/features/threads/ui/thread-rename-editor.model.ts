// Request a title for one row and change the editor before the reply. The surviving editor determines
// whether a returned title can still be displayed.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

const law = {
  statement: "Archiving retires only that row, and its late generation cannot replace a live editor.",
  authority: "Thread list editor ownership",
  limits: "Late generated success or rejection, and manual save after a current generation fails.",
};

type History = boolean | "current generation fails";
export function expectedHistory(history: History) {
  if (history === "current generation fails")
    return [
      { checkpoint: "generation failure", value: { draft: "Manual title", editing: true, failures: ["Title unavailable"] } },
      { checkpoint: "manual save", value: { renamed: [["other", "Manual title"]], closed: true } },
    ];
  return [
    { checkpoint: "retired", value: true },
    { checkpoint: "editors", value: [false, "editing", "My unsaved title"] },
  ];
}

export const definition = {
  id: "title.editor-generation",
  law,
  histories: [true, false, "current generation fails"] as History[],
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
} satisfies OracleDefinition<History>;
