import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

type Reviewer = "user" | "auto_review" | "guardian_subagent";
type History = { control: "shield" | "command"; configured: Reviewer; override: Reviewer | null; allowed: readonly Reviewer[] };
const both = ["user", "auto_review"] as const;
const cases: Omit<History, "control">[] = [
  { configured: "user", override: null, allowed: both },
  { configured: "user", override: null, allowed: ["user"] },
  { configured: "auto_review", override: null, allowed: both },
  { configured: "auto_review", override: null, allowed: ["auto_review"] },
  { configured: "user", override: "auto_review", allowed: both },
  { configured: "auto_review", override: "user", allowed: both },
  { configured: "user", override: "auto_review", allowed: ["auto_review"] },
  { configured: "auto_review", override: "user", allowed: ["user"] },
  { configured: "user", override: "guardian_subagent", allowed: both },
];
export const definition = {
  id: "runtime.reviewer-policy",
  law: {
    statement:
      "The shield shows the thread’s reviewer when Codex reports one, otherwise the vault default. The shield and /auto-review both request the opposite reviewer only if requirements permit it; otherwise the current selection stays in place.",
    authority:
      "Both controls must respect [allowedApprovalsReviewers](../src/generated/app-server/v2/ConfigRequirements.ts). A resumed thread uses [approvalsReviewer](../src/generated/app-server/v2/ThreadResumeResponse.ts) when present.",
    limits:
      "A new panel uses the vault default. A resumed conversation uses the reviewer in the server response. Managed requirements can fix either selection.",
  },
  histories: (["shield", "command"] as const).flatMap((control) => cases.map((c) => ({ ...c, control }))),
  model: ({ configured, override, allowed }: History) => {
    const current = override ?? configured;
    const next = current === "user" ? "auto_review" : "user";
    const change = allowed.includes(next);
    return [
      { checkpoint: "initial reviewer", value: current !== "user" },
      {
        checkpoint: "reviewer selection",
        value: {
          updates: change && override !== null ? [{ threadId: "thread-1", approvalsReviewer: next }] : [],
          active: (change ? next : current) !== "user",
        },
      },
    ];
  },
  check: (_, trace, expected) => differs("reviewer", "policy", trace, expected) ?? pass,
  calibrations: [
    {
      name: "blocked reviewer sent to Codex",
      law: "policy",
      history: { enumerated: 1 },
      corrupt: () => [
        { checkpoint: "initial reviewer", value: false },
        {
          checkpoint: "reviewer selection",
          value: { updates: [{ threadId: "thread-1", approvalsReviewer: "auto_review" }], active: false },
        },
      ],
    },
  ],
} satisfies OracleDefinition<History>;
