// After each resume the new turn owns its output. Deliver deltas and completions for earlier turns while
// the current one is still visible.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement: "Each resumed conversation accepts only its current turn's deltas and terminal event.",
  authority: "docs/design.md — conversation ownership and turn scope",
  limits: "Two thread IDs, at most eight resumes and ten deliveries per visit.",
};

export interface Visit {
  thread: string;
  deliveries: { age: number; kind: string }[];
}
export function expectedTurns(visits: Visit[]) {
  return visits.flatMap(({ thread, deliveries }, index) => {
    const turn = `turn-${index}`;
    let running = true,
      answer = "";
    const value = () => ({ thread, running, turn: running ? turn : null, rows: answer ? [[answer, turn]] : [] });
    return [
      { checkpoint: "resume", value: value() },
      ...deliveries.map(({ age, kind }, position) => {
        if (running && (age === 0 || index === 0)) {
          if (kind === "complete") running = false;
          else answer += String(position);
        }
        return { checkpoint: "delivery", value: value() };
      }),
    ];
  });
}

const visit = fc.record({
  thread: fc.constantFrom("a", "b"),
  deliveries: fc.array(
    fc.record({
      age: fc.nat(3),
      kind: fc.constantFrom("delta", "complete"),
    }),
    { maxLength: 10, size: "max" },
  ),
});

export const definition = {
  id: "conversation.turn-isolation",
  law,
  histories: {
    arbitrary: fc.array(visit, { minLength: 2, maxLength: 8 }),
    states: ["old completion reaches a newer conversation"],
    constructed: [
      {
        name: "old completion reaches a newer conversation",
        enters: ["old completion reaches a newer conversation"],
        build: (history) => [
          { thread: "a", deliveries: [] },
          { thread: "b", deliveries: [{ age: 1, kind: "complete" }] },
          ...history.slice(0, 6),
        ],
      },
    ],
    runs: 100,
    fixedSeeds: [3257],
    fixed: [
      {
        name: "late completion after switching",
        history: [
          { thread: "a", deliveries: [] },
          {
            thread: "b",
            deliveries: [
              { age: 0, kind: "delta" },
              { age: 1, kind: "delta" },
              { age: 1, kind: "complete" },
              { age: 0, kind: "complete" },
            ],
          },
        ],
      },
    ],
  },
  reached: (history) =>
    history.some(
      (visit, i) =>
        i > 0 && history[i - 1]?.thread !== visit.thread && visit.deliveries.some((event) => event.age === 1 && event.kind === "complete"),
    )
      ? ["old completion reaches a newer conversation"]
      : [],
  model: expectedTurns,
  check: (_, trace, expected) => differs("active turn", "isolation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale completion closes the current turn",
      law: "isolation",
      history: { fixed: "late completion after switching" },
      corrupt: (t) => t.map((e, i) => (i === 4 ? { ...e, value: { ...(e.value as object), running: false, turn: null } } : e)),
    },
  ],
} satisfies OracleDefinition<Visit[]>;
