// Selection order determines who may adopt history. Reply order independently determines when a successful
// resume becomes a shared fact.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "Only the most recently requested open may adopt a conversation and its history. If it fails, earlier replies still cannot take its place. Successfully resumed threads remain visible in the shared list even when they are not selected.",
  authority: "docs/design.md — Which state wins",
  limits: "Two to eight overlapping selections with reordered successes and failures.",
};

export interface Selections {
  choices: { thread: string; fail: boolean }[];
  order: number[];
}
export function expectedActivation({ choices, order }: Selections) {
  let active: string | null = null,
    items: string[] = [];
  const shared = new Set<string>();
  const trace: { checkpoint: string; value: unknown }[] = [];
  for (const index of order) {
    const choice = choices[index];
    if (!choice) throw new Error("Missing selection");
    if (!choice.fail) shared.add(choice.thread);
    const adopted = index === choices.length - 1 && !choice.fail;
    if (adopted) {
      active = choice.thread;
      items = [`reply-${index}`];
    }
    trace.push({ checkpoint: "reply", value: [adopted, active, items, [...shared].sort()] });
  }
  trace.push({ checkpoint: "join and focus", value: [!choices.at(-1)?.fail, true] });
  if (active) trace.push({ checkpoint: "reopen selected thread", value: true });
  return trace;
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
  law,
  histories: {
    arbitrary: selections,
    states: ["old successful resume after latest refusal"],
    constructed: [
      {
        name: "old successful resume after latest refusal",
        enters: ["old successful resume after latest refusal"],
        build: (history) => ({
          choices: history.choices.map((choice, i) => ({
            ...choice,
            fail: i === 0 ? false : i === history.choices.length - 1 || choice.fail,
          })),
          order: [history.choices.length - 1, ...history.order.filter((i) => i !== history.choices.length - 1 && i !== 0), 0],
        }),
      },
    ],
    runs: 200,
    fixedSeeds: [20261206],
    fixed: [{ name: "return to A with an earlier A outstanding", history: returning }],
  },
  reached: (history) =>
    history.choices.at(-1)?.fail &&
    history.order.slice(history.order.indexOf(history.choices.length - 1) + 1).some((i) => !history.choices[i]?.fail)
      ? ["old successful resume after latest refusal"]
      : [],
  model: expectedActivation,
  check: (_, trace, expected) => differs("selection", "adoption", trace, expected) ?? pass,
  calibrations: [
    {
      name: "older selection overwrites the newer history",
      law: "adoption",
      history: { fixed: "return to A with an earlier A outstanding" },
      corrupt: (t) => t.map((entry, index) => (index === 2 ? { ...entry, value: [true, "a-0", ["reply-0"], ["a-0"]] } : entry)),
    },
  ],
} satisfies OracleDefinition<Selections>;
