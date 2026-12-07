import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory(failures: { web: boolean; rejected: boolean }[]) {
  const attempts = failures.length + 1;
  return [
    ...failures.map(() => ({ checkpoint: "retry", value: ["forked", null, [], [false]] })),
    { checkpoint: "awaiting acceptance", value: 0 },
    {
      checkpoint: "accepted",
      value: [
        true,
        1,
        Array.from({ length: attempts }, () => "forked"),
        [["source", "create"], ...failures.map(() => ["source", "retry"])],
        [["source", false]],
      ],
    },
  ];
}

export const definition = {
  id: "submission.fork-retry",
  law: {
    statement:
      "A rejected first turn retains the created fork. Retrying publishes only one fork and archives its source exactly once after acceptance.",
    authority: "README — deferred fork and archive",
    limits: "One to five failed direct or web submissions, then acceptance.",
  },
  histories: {
    arbitrary: fc.array(fc.record({ rejected: fc.boolean(), web: fc.boolean() }), { minLength: 1, maxLength: 5 }),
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
  model: expectedHistory,
  check: (_, trace, expected) => differs("fork", "retry", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retry archives the source before acknowledgement",
      law: "retry",
      history: { fixed: "rejected web then direct retry" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "awaiting acceptance" ? { ...entry, value: 1 } : entry)),
    },
    {
      name: "rejected turn archives the source",
      law: "retry",
      history: { fixed: "rejected web then direct retry" },
      corrupt: (t) => [{ checkpoint: "retry", value: ["forked", null, [["source", false]], [false]] }, ...t.slice(1)],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
