// Join the supplied chunks in order to predict the complete content. Fragment boundaries can split markup
// or Unicode while item identity stays stable.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement: "Assistant, plan and tool text preserve every chunk in arrival order, without changing their established identities.",
  authority: "Conversation stream delivery contract",
  limits: "Up to ten Unicode chunks per source.",
};

export function expectedHistory(chunks: string[]) {
  let text = "";
  return chunks.map((chunk) => {
    text += chunk;
    return {
      checkpoint: "chunk",
      value: [
        [["command", text]],
        ["rendered-assistant", "assistant", "assistantResponse", "turn", `start${text}`],
        ["plan", "plan", "proposedPlan", "turn", text],
        ["work", "turn", `Working: ${text}`],
        ["tool", "tool", "turn", text],
      ],
    };
  });
}

export const definition = {
  id: "stream.chunk-boundaries",
  law,
  histories: {
    arbitrary: fc.array(fc.string({ unit: fc.constantFrom(...Array.from(new Set("<>/\na あ😀proposed_planWork"))), maxLength: 20 }), {
      minLength: 1,
      maxLength: 10,
    }),
    states: ["plan tag spans a chunk boundary"],
    constructed: [
      {
        name: "plan tag spans a chunk boundary",
        enters: ["plan tag spans a chunk boundary"],
        build: (history) => ["<proposed_", "plan>", ...history.slice(0, 7), "</proposed_plan>"],
      },
    ],
    runs: 100,
    fixedSeeds: [119],
    fixed: [{ name: "split plan tag", history: ["<proposed_", "plan>\nWork", "\n</proposed_plan>"] }],
  },
  reached: (history) =>
    history.some((chunk, i) => chunk.endsWith("<proposed_") && history[i + 1]?.startsWith("plan>"))
      ? ["plan tag spans a chunk boundary"]
      : [],
  model: expectedHistory,
  check: (_, trace, expected) => differs("chunk", "stream", trace, expected) ?? pass,
  calibrations: [
    {
      name: "final chunk lost",
      law: "stream",
      history: { fixed: "split plan tag" },
      corrupt: (t) => [...t.slice(0, -1), ...t.slice(1, 2)],
    },
  ],
} satisfies OracleDefinition<string[]>;
