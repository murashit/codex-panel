// A thread ID identifies a conversation within one Codex environment. An external preference
// update can preserve that environment or replace it while the settings view remains open.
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
      "Archive settings permanently delete the selected conversation after confirmation; execution context lifetime in docs/design.md.",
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
          { checkpoint: "first click", value: [true, true, true, 0, 0] },
          { checkpoint: "after reload", value: [true, history === "same environment"] },
          ...(history === "replace environment" ? [{ checkpoint: "retired row actions", value: [0, 0] }] : []),
          { checkpoint: "next click", value: history === "same environment" ? [1, 0] : [0, 0] },
          ...(history === "replace environment" ? [{ checkpoint: "confirm new conversation", value: [0, 1] }] : []),
        ],
  check: (_, trace, expected) => differs("confirmation", "environment", trace, expected) ?? pass,
  calibrations: [
    {
      name: "confirmation transfers to another conversation with the same ID",
      law: "environment",
      history: { enumerated: 0 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "next click" ? { ...entry, value: [0, 1] } : entry)),
    },
  ],
} satisfies OracleDefinition<History>;
