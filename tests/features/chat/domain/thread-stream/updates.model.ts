// Only the completed item may change. Its prior output supplies the displayed text when the completion
// omits output.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement: "An upsert preserves row order and unrelated item values and retains partial output when completion omits it.",
  authority: "Conversation item update contract",
  limits: "Up to twelve existing distinct IDs and one completion.",
};

export function expectedHistory({
  ids,
  targetId,
  previousOutput,
  nextOutput,
}: {
  ids: number[];
  targetId: number;
  previousOutput: string;
  nextOutput: string;
}) {
  const present = ids.includes(targetId);
  const rows = (present ? ids : [...ids, targetId]).map((id) =>
    id === targetId
      ? [String(id), "Completed", "completed", nextOutput || (present ? previousOutput : "")]
      : [String(id), "Running", null, `running ${id}`],
  );
  return { rows, unchanged: true };
}

export const definition = {
  id: "stream.upsert",
  law,
  histories: {
    arbitrary: fc.record({
      ids: fc.uniqueArray(fc.integer({ min: 0, max: 20 }), { maxLength: 12 }),
      targetId: fc.integer({ min: 0, max: 20 }),
      previousOutput: fc.string({ maxLength: 20 }),
      nextOutput: fc.string({ maxLength: 20 }),
    }),
    states: ["completion omits an existing item’s output"],
    constructed: [
      {
        name: "completion omits an existing item’s output",
        enters: ["completion omits an existing item’s output"],
        build: (history) => ({
          ...history,
          ids: [history.targetId, ...history.ids.filter((id) => id !== history.targetId).slice(0, 11)],
          previousOutput: history.previousOutput || "partial",
          nextOutput: "",
        }),
      },
    ],
    runs: 100,
    fixedSeeds: [390],
    fixed: [
      { name: "completion omits output", history: { ids: [1], targetId: 1, previousOutput: "partial", nextOutput: "" } },
      { name: "completion replaces output", history: { ids: [2, 1], targetId: 1, previousOutput: "partial", nextOutput: "complete" } },
    ],
  },
  reached: (history) =>
    history.ids.includes(history.targetId) && history.previousOutput.length > 0 && history.nextOutput === ""
      ? ["completion omits an existing item’s output"]
      : [],
  model: expectedHistory,
  check: (_, trace, expected) => differs("upsert", "upsert", trace, [{ checkpoint: "upsert", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "empty completion erases partial text",
      law: "upsert",
      history: { fixed: "completion omits output" },
      corrupt: () => [{ checkpoint: "upsert", value: { rows: [["1", "Completed", "completed", ""]], unchanged: true } }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
