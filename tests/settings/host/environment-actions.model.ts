import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

interface History {
  scenario: string;
  editing: boolean;
}

export const definition = {
  id: "settings.environment-actions",
  law: {
    statement:
      "Deleting an archived conversation requires confirmation for that conversation in its current Codex environment. Changing an unrelated preference preserves the pending confirmation. Retired archive and hook controls cannot perform actions in the replacement environment.",
    authority:
      "[Which state wins](design.md#which-state-wins). An archived thread with the same ID in another environment needs its own deletion confirmation.",
    limits:
      "Two environments expose different archived conversations with the same ID. The settings view stays open across a preference reload.",
  },
  histories: ["replace environment", "same environment", "replace hooks"].flatMap((scenario) =>
    [false, true].map((editing) => ({ scenario, editing })),
  ),
  model: ({ scenario: history }: History) =>
    history === "replace hooks"
      ? [
          { checkpoint: "original hook actions enabled", value: [true, true] },
          { checkpoint: "retired hook controls", value: [[], []] },
          {
            checkpoint: "current hook controls",
            value: [[], [[{ review: { trusted_hash: "new-hash" } }], [{ format: { enabled: true } }]]],
          },
        ]
      : [
          { checkpoint: "first click", value: [true, true, true, [], []] },
          { checkpoint: "after reload", value: [true, history === "same environment"] },
          ...(history === "replace environment" ? [{ checkpoint: "retired row actions", value: [[], []] }] : []),
          { checkpoint: "next click", value: history === "same environment" ? [[["thread/delete", "shared-id"]], []] : [[], []] },
          ...(history === "replace environment"
            ? [{ checkpoint: "confirm new conversation", value: [[], [["thread/delete", "shared-id"]]] }]
            : []),
        ],
  check: (_, trace, expected) => differs("confirmation", "environment", trace, expected) ?? pass,
  calibrations: [
    {
      name: "confirmation transfers to another conversation with the same ID",
      law: "environment",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "next click" ? { ...entry, value: [[], [["thread/delete", "shared-id"]]] } : entry)),
    },
  ],
} satisfies OracleDefinition<History>;
