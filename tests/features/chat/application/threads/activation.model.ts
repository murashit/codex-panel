import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export interface Selections {
  choices: { thread: string; fail: boolean }[];
  order: number[];
}
export function expectedActivation({ choices, order }: Selections) {
  let active: string | null = null,
    items: string[] = [];
  const records: string[] = [];
  const trace: { checkpoint: string; value: unknown }[] = [];
  for (const index of order) {
    const choice = choices[index];
    if (!choice) throw new Error("Missing selection");
    if (!choice.fail) records.push(choice.thread);
    const adopted = index === choices.length - 1 && !choice.fail;
    if (adopted) {
      active = choice.thread;
      items = [`reply-${index}`];
    }
    trace.push({ checkpoint: "reply", value: [adopted, active, items] });
  }
  return [...trace, { checkpoint: "side effects", value: [records, active ? 1 : 0, active ? 0 : 1, 0] }];
}

// Alternating ID suffixes start a new activation on every selection.
const selections = fc.oneof(
  ...Array.from({ length: 7 }, (_, i) => {
    const indices = Array.from({ length: i + 2 }, (_, index) => index);
    return fc.record({
      choices: fc.tuple(
        ...indices.map((index) =>
          fc.record({
            thread: fc.constantFrom(`a-${index % 2}`, `b-${index % 2}`),
            fail: fc.boolean(),
          }),
        ),
      ),
      order: fc.shuffledSubarray(indices, { minLength: indices.length, maxLength: indices.length }),
    });
  }),
);

const returning = {
  choices: [
    { thread: "a-0", fail: false },
    { thread: "b-1", fail: true },
    { thread: "a-0", fail: false },
  ],
  order: [2, 1, 0],
};

export const definition = {
  id: "conversation.activation",
  law: {
    statement:
      "Only the most recently requested open may adopt a conversation and its history. If it fails, earlier replies still cannot take its place. Every successful resume records its shared thread fact.",
    authority: "docs/design.md — Which state wins",
    limits: "Two to eight overlapping selections with reordered successes and failures.",
  },
  histories: {
    arbitrary: selections,
    runs: 200,
    fixedSeeds: [20261206],
    fixed: [{ name: "return to A with an earlier A outstanding", history: returning }],
  },
  model: expectedActivation,
  check: (_, trace, expected) => differs("selection", "adoption", trace, expected) ?? pass,
  calibrations: [
    {
      name: "older selection overwrites the newer history",
      law: "adoption",
      history: { fixed: "return to A with an earlier A outstanding" },
      corrupt: (t) => t.map((entry, index) => (index === 2 ? { ...entry, value: [true, "a-0", ["reply-0"]] } : entry)),
    },
  ],
} satisfies OracleDefinition<Selections>;
