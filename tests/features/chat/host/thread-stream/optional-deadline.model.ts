// Edits extend the deadline from the editing time. Replaying a request can replace its reply channel while
// preserving the deadline already shown.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement: "Only edits extend the displayed deadline. Timeout replies once through the latest responder and discards the expired draft.",
  authority: "Optional user-input deadline contract",
  limits: "One request, up to twelve edits and replays.",
};

export type Step = [string, number];
export function expectedDeadline(steps: Step[]) {
  let now = 0,
    expires = 120000;
  const trace: { checkpoint: string; value: unknown }[] = [];
  for (const [operation, elapsed] of steps) {
    now += elapsed;
    if (operation === "edit") expires = now + 120000;
    trace.push({ checkpoint: "deadline", value: expires });
  }
  const retired = steps.filter(([operation]) => operation === "replay").map(() => []);
  return [
    ...trace,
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
    arbitrary: fc.array(step, { minLength: 1, maxLength: 12 }),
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
      corrupt: (t) => t.map((v, i) => (i === 1 ? { checkpoint: v.checkpoint, value: 120600 } : v)),
    },
  ],
} satisfies OracleDefinition<Step[]>;
