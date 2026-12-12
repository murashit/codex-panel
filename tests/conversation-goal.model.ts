import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "./support/oracle-definition";

export const definition = {
  id: "goals.empty-panel",
  law: {
    statement:
      "Submitting /goal set in an empty panel saves the objective on the newly created conversation. Opening another conversation while connection is pending keeps that conversation free of the earlier goal.",
    authority:
      "Set a [goal](../README.md#work-with-codex-in-obsidian) before connecting. A thread created for that goal may adopt it. Opening an existing conversation in the meantime does not authorize changing its goal.",
    limits: "One pending connection, one objective, with or without navigation before initialization.",
  },
  histories: ["stay", "open another conversation"],
  model: (history: string) => [
    {
      checkpoint: "after connecting",
      value:
        history === "stay"
          ? { thread: "thread-new", created: 1, visibleGoal: true, goals: [["thread-new", "Finish the draft"]] }
          : { thread: "other", created: 0, visibleGoal: false, goals: [] },
    },
  ],
  check: (_, trace, expected) => differs("goals", "save destination", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a goal follows navigation into another conversation",
      law: "save destination",
      history: { enumerated: 1 },
      corrupt: () => [
        {
          checkpoint: "after connecting",
          value: { thread: "other", created: 0, visibleGoal: false, goals: [["other", "Finish the draft"]] },
        },
      ],
    },
  ],
} satisfies OracleDefinition<string>;
