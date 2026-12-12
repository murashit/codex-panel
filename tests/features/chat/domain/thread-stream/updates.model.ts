import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "Completing a command updates its work details in place or appends a newly reported command. Neighboring commands keep their details and position. Missing final output does not erase streamed output.",
  authority:
    "A [command record](../src/generated/app-server/v2/ThreadItem.ts) can lack final output. The test preserves streamed text for that ID even when the final output is empty. A different ID starts a separate item.",
  limits: "Up to twelve commands with distinct IDs and one completion; no output may be represented as absent or empty.",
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
  nextOutput?: string;
}) {
  const present = ids.includes(targetId);
  return (present ? ids : [...ids, targetId]).map((id) =>
    id === targetId
      ? [String(id), `command ${id}`, `/work/${id}`, "Completed", "completed", nextOutput || (present ? previousOutput : "")]
      : [String(id), `command ${id}`, `/work/${id}`, "Running", "running", `running ${id}`],
  );
}

export const definition = {
  id: "stream.upsert",
  law,
  histories: {
    arbitrary: fc.record(
      {
        ids: fc.uniqueArray(fc.integer({ min: 0, max: 20 }), { maxLength: 12 }),
        targetId: fc.integer({ min: 0, max: 20 }),
        previousOutput: fc.string({ maxLength: 20 }),
        nextOutput: fc.string({ maxLength: 20 }),
      },
      { requiredKeys: ["ids", "targetId", "previousOutput"] },
    ),
    states: ["completion omits an existing item’s output"],
    constructed: [
      {
        name: "completion omits an existing item’s output",
        enters: ["completion omits an existing item’s output"],
        build: (history) => ({
          targetId: history.targetId,
          ids: [history.targetId, ...history.ids.filter((id) => id !== history.targetId).slice(0, 11)],
          previousOutput: history.previousOutput || "partial",
        }),
      },
    ],
    runs: 100,
    fixedSeeds: [390],
    fixed: [
      { name: "completed command has no output", history: { ids: [1], targetId: 1, previousOutput: "", nextOutput: "" } },
      { name: "completion has empty output", history: { ids: [1], targetId: 1, previousOutput: "partial", nextOutput: "" } },
      { name: "completion omits output", history: { ids: [1], targetId: 1, previousOutput: "partial" } },
      { name: "completion replaces output", history: { ids: [2, 1], targetId: 1, previousOutput: "partial", nextOutput: "complete" } },
    ],
  },
  reached: (history) =>
    history.ids.includes(history.targetId) && history.previousOutput.length > 0 && history.nextOutput === undefined
      ? ["completion omits an existing item’s output"]
      : [],
  model: expectedHistory,
  check: (_, trace, expected) => differs("upsert", "upsert", trace, [{ checkpoint: "work details", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "missing output erases partial text",
      law: "upsert",
      history: { fixed: "completion omits output" },
      corrupt: () => [{ checkpoint: "work details", value: [["1", "command 1", "/work/1", "Completed", "completed", ""]] }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
