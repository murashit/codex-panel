// The fork already exists when its first turn fails. Retry in that fork and inspect the source before and
// after the successful acknowledgement.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "The first accepted turn commits one replacement fork, even after retries. Archive the unchanged source only after acceptance. If the source advanced, could not be checked, or could not be archived, keep both conversations available and explain why.",
  authority: "Maintainer-approved fork replacement workflow; docs/design.md — do not discard established thread facts.",
  limits:
    "A fork explicitly prepared to replace its source. Zero to five failed direct or web turns, then acceptance. Ordinary forks do not request replacement.",
};

const dispositions = ["unchanged", "advanced", "unreadable", "archive refused", "archive error"] as const;
interface History {
  failures: { web: boolean; rejected: boolean }[];
  source: (typeof dispositions)[number];
}
export function expectedHistory({ failures, source }: History) {
  const attempts = failures.length + 1;
  return [
    ...failures.map(() => ({ checkpoint: "retry", value: ["forked", [], ["forked", "source"]] })),
    { checkpoint: "awaiting acceptance", value: { archived: 0, visiblePrompt: true } },
    {
      checkpoint: "accepted",
      value: {
        turnAccepted: true,
        forksCreated: 1,
        submittedTo: Array.from({ length: attempts }, () => "forked"),
        text: ["revised prompt"],
        visible: source === "unchanged" ? ["forked"] : ["forked", "source"],
        archive: source === "advanced" || source === "unreadable" ? [] : [["source", false]],
        warningIfNeeded: true,
      },
    },
  ];
}

export const definition = {
  id: "submission.fork-retry",
  law,
  histories: {
    arbitrary: fc.record({
      failures: fc.array(fc.record({ rejected: fc.boolean(), web: fc.boolean() }), { maxLength: 5 }),
      source: fc.constantFrom(...dispositions),
    }),
    states: ["web rejection followed by direct retry"],
    constructed: [
      {
        name: "web rejection followed by direct retry",
        enters: ["web rejection followed by direct retry"],
        build: (history) => ({
          ...history,
          failures: [{ web: true, rejected: true }, { web: false, rejected: false }, ...history.failures.slice(0, 3)],
        }),
      },
    ],
    runs: 100,
    fixedSeeds: [910],
    fixed: [
      {
        name: "rejected web then direct retry",
        history: {
          source: "unchanged" as const,
          failures: [
            { web: true, rejected: true },
            { web: false, rejected: false },
          ],
        },
      },
      { name: "source advances before acceptance", history: { failures: [], source: "advanced" as const } },
      ...dispositions.map((source) => ({ name: `source: ${source}`, history: { failures: [{ web: false, rejected: true }], source } })),
    ],
  },
  reached: ({ failures }) =>
    failures.some((attempt, i) => attempt.web && attempt.rejected && failures[i + 1]?.web === false)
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
      corrupt: (t) => [{ checkpoint: "retry", value: ["forked", [["source", false]], ["forked", "source"]] }, ...t.slice(1)],
    },
    {
      name: "an advanced source disappears from the list",
      law: "retry",
      history: { fixed: "source advances before acceptance" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "accepted" ? { ...entry, value: { ...Object(entry.value), visible: ["forked"] } } : entry,
        ),
    },
  ],
} satisfies OracleDefinition<History>;
