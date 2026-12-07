import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedHistory(change: string) {
  return [
    { checkpoint: "invalid", value: [change === "changed" ? "Edited this sentence." : "Revise this sentence.", true, 1, true, true] },
    { checkpoint: "new selection", value: [2, true] },
    { checkpoint: "apply", value: ["Recovered rewrite.", false] },
  ];
}

export const definition = {
  id: "rewrite.editor-target",
  law: {
    statement:
      "Changing or replacing the selected file or editing the target retires the proposal permanently. A fresh selection may be rewritten.",
    authority: "README selection rewrite and editor invalidation contract",
    limits: "Changed or restored selection, replaced file and renamed file.",
  },
  histories: ["changed", "restored", "replaced-file", "renamed-file"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "rewrite.editor-target", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale proposal edits a restored selection",
      law: "rewrite.editor-target",
      history: { enumerated: 1 },
      corrupt: (t) => [{ checkpoint: "invalid", value: ["Rewritten sentence.", true, 1, true, true] }, ...t.slice(1)],
    },
  ],
} satisfies OracleDefinition<string>;
