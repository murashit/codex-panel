import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "A successful save closes only the editor that submitted an unchanged draft; later edits, reopened editors and failed saves keep their draft.",
  authority:
    "[Drafts and selections](design.md#drafts-and-selections). Reopening the same text starts a new edit. The old save may close only the original unchanged editor.",
  limits: "One save interrupted by an edit or a same-text reopen.",
};

export function expectedHistory(scenario: string) {
  return {
    writes: [["thread", { objective: "Draft A" }]],
    saved: scenario !== "rejected" && scenario !== "not started",
    editor: scenario === "unchanged" ? null : { objectiveDraft: scenario === "edited" ? "Draft B" : "Draft A" },
  };
}

export const definition = {
  id: "goals.pending-save",
  law,
  histories: ["unchanged", "edited", "reopened", "not started", "rejected"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("editor", "save", trace, [{ checkpoint: "editor", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "save closes a newer editor",
      law: "save",
      history: { enumerated: 2 },
      corrupt: (trace) => trace.map((entry) => ({ ...entry, value: { ...(entry.value as object), editor: null } })),
    },
  ],
} satisfies OracleDefinition<string>;
