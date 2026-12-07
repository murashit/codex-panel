import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory(scenario: string) {
  return scenario === "unchanged" ? null : { objectiveDraft: scenario === "edited" ? "Draft B" : "Draft A" };
}

export const definition = {
  id: "goals.pending-save",
  law: {
    statement:
      "A successful save closes only the editor that submitted an unchanged draft; later edits, reopened editors and failed saves keep their draft.",
    authority: "Goal editor save and retry contract",
    limits: "One save interrupted by an edit or a same-text reopen.",
  },
  histories: ["unchanged", "edited", "reopened", "failed"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("editor", "save", trace, [{ checkpoint: "editor", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "save closes a newer editor",
      law: "save",
      history: { enumerated: 2 },
      corrupt: () => [{ checkpoint: "editor", value: null }],
    },
  ],
} satisfies OracleDefinition<string>;
