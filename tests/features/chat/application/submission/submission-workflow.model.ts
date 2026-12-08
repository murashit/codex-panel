// The fork already exists when its first turn fails. Retry in that fork and inspect the source before and
// after the successful acknowledgement.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "A rejected first turn retains the created fork. Retrying publishes only one fork and archives its source exactly once after acceptance.",
  authority: "README — deferred fork and archive",
  limits: "One to five failed direct or web submissions, then acceptance.",
};

export function expectedHistory(failures: { web: boolean; rejected: boolean }[]) {
  const attempts = failures.length + 1;
  return [
    ...failures.map(() => ({ checkpoint: "retry", value: ["forked", null, [], ["forked", "source"]] })),
    { checkpoint: "awaiting acceptance", value: { archived: 0, visiblePrompt: true } },
    {
      checkpoint: "accepted",
      value: [true, 1, Array.from({ length: attempts }, () => "forked"), ["revised prompt"], ["forked"], [["source", false]]],
    },
  ];
}

export const definition = {
  id: "submission.fork-retry",
  law,
  histories: {
    arbitrary: fc.array(fc.record({ rejected: fc.boolean(), web: fc.boolean() }), { minLength: 1, maxLength: 5 }),
    states: ["web rejection followed by direct retry"],
    constructed: [
      {
        name: "web rejection followed by direct retry",
        enters: ["web rejection followed by direct retry"],
        build: (history) => [{ web: true, rejected: true }, { web: false, rejected: false }, ...history.slice(0, 3)],
      },
    ],
    runs: 100,
    fixedSeeds: [910],
    fixed: [
      {
        name: "rejected web then direct retry",
        history: [
          { web: true, rejected: true },
          { web: false, rejected: false },
        ],
      },
    ],
  },
  reached: (history) =>
    history.some((attempt, i) => attempt.web && attempt.rejected && history[i + 1]?.web === false)
      ? ["web rejection followed by direct retry"]
      : [],
  model: expectedHistory,
  check: (_, trace, expected) => differs("fork", "retry", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retry archives the source before acknowledgement",
      law: "retry",
      history: { fixed: "rejected web then direct retry" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "awaiting acceptance" ? { ...entry, value: { archived: 1, visiblePrompt: true } } : entry,
        ),
    },
    {
      name: "rejected turn archives the source",
      law: "retry",
      history: { fixed: "rejected web then direct retry" },
      corrupt: (t) => [{ checkpoint: "retry", value: ["forked", null, [["source", false]], ["forked", "source"]] }, ...t.slice(1)],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
