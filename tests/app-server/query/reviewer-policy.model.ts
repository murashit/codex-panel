import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

type History = { control: "shield" | "command"; allowed: boolean };
export const definition = {
  id: "runtime.reviewer-policy",
  law: {
    statement:
      "The shield and /auto-review can enable automatic approval review when permitted. When requirements forbid it, both controls leave the thread’s reviewer unchanged.",
    authority: "Maintainer decision on managed reviewer restrictions across both controls.",
    limits: "An active conversation with human review selected. Each control is used once under each policy.",
  },
  histories: (["shield", "command"] as const).flatMap((control) => [true, false].map((allowed) => ({ control, allowed }))),
  model: (history: History) => [
    {
      checkpoint: "reviewer selection",
      value: { updates: history.allowed ? [{ threadId: "thread-1", approvalsReviewer: "auto_review" }] : [], active: history.allowed },
    },
  ],
  check: (_, trace, expected) => differs("reviewer", "policy", trace, expected) ?? pass,
  calibrations: [
    {
      name: "blocked reviewer sent to Codex",
      law: "policy",
      history: { enumerated: 1 },
      corrupt: () => [
        {
          checkpoint: "reviewer selection",
          value: { updates: [{ threadId: "thread-1", approvalsReviewer: "auto_review" }], active: false },
        },
      ],
    },
  ],
} satisfies OracleDefinition<History>;
