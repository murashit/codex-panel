import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "An optional question warns the reader before it times out two minutes after receipt or the last edit. A replay changes the responder, not the deadline. On timeout only the latest responder receives an empty answer, and the expired draft is discarded.",
  authority:
    "Codex marks a [question](../src/generated/app-server/v2/ToolRequestUserInputParams.ts) as blocking or optional. The two-minute interval is a Panel expectation. Editing restarts the clock, while replay to a different responder leaves it running.",
  limits: "One request, up to twelve edits and replays.",
};

export type Step = [string, number];
export function expectedDeadline(steps: Step[]) {
  const retired = steps.filter(([operation]) => operation === "replay").map(() => []);
  return [
    { checkpoint: "expiry warning", value: true },
    { checkpoint: "before timeout", value: [...retired, []] },
    { checkpoint: "expired", value: [[...retired, [[{ answers: {} }]]], 0] },
    { checkpoint: "late draft", value: null },
  ];
}

const step = fc.tuple(fc.constantFrom("edit", "replay"), fc.integer({ min: 0, max: 1000 }));

export const definition = {
  id: "requests.optional-deadline",
  law,
  histories: {
    arbitrary: fc.array(step, { maxLength: 12 }),
    states: ["responder replaced after an edit"],
    constructed: [
      {
        name: "responder replaced after an edit",
        enters: ["responder replaced after an edit"],
        build: (history) => [["edit", 100], ["replay", 100], ...history.slice(0, 10)],
      },
    ],
    runs: 50,
    fixedSeeds: [20261206],
    fixed: [
      { name: "untouched question", history: [] },
      {
        name: "replay after edit",
        history: [
          ["edit", 500],
          ["replay", 100],
        ] as Step[],
      },
    ],
  },
  reached: (history) =>
    history.some(([kind], i) => kind === "edit" && history.slice(i + 1).some(([later]) => later === "replay"))
      ? ["responder replaced after an edit"]
      : [],
  model: expectedDeadline,
  check: (_, trace, expected) => differs("request", "deadline", trace, expected) ?? pass,
  calibrations: [
    {
      name: "untouched question has no countdown",
      law: "deadline",
      history: { fixed: "untouched question" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "expiry warning" ? { ...entry, value: false } : entry)),
    },
    {
      name: "expired replay also answers the retired responder",
      law: "deadline",
      history: { fixed: "replay after edit" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "expired" ? { ...entry, value: [[[[{ answers: {} }]], [[{ answers: {} }]]], 0] } : entry,
        ),
    },
    {
      name: "replay extends deadline",
      law: "deadline",
      history: { fixed: "replay after edit" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "expired" ? { ...entry, value: [[[], []], 1] } : entry)),
    },
  ],
} satisfies OracleDefinition<Step[]>;
