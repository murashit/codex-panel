import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "A successful save closes only the editor that submitted an unchanged draft; later edits, reopened editors and failed saves keep their draft.",
  authority:
    "An earlier [goal save](https://github.com/murashit/codex-panel/commit/dafdad6132b82b3c10d77927bba4f18343f72530) must preserve later edits. The test treats reopening the editor as a new edit even when the text matches.",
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
