import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory(chunks: string[]) {
  let text = "";
  return chunks.map((chunk) => {
    text += chunk;
    return {
      checkpoint: "chunk",
      value: [
        ["rendered-assistant", "assistant", "assistantResponse", "turn", `start${text}`],
        ["plan", "plan", "proposedPlan", "turn", text],
        ["tool", "tool", "turn", text],
      ],
    };
  });
}

export const definition = {
  id: "stream.chunk-boundaries",
  law: {
    statement: "Assistant, plan and tool text preserve every chunk in arrival order, without changing their established identities.",
    authority: "Conversation stream delivery contract",
    limits: "Up to ten Unicode chunks per source.",
  },
  histories: {
    arbitrary: fc.array(fc.string({ unit: fc.constantFrom(...Array.from(new Set("<>/\na あ😀proposed_planWork"))), maxLength: 20 }), {
      minLength: 1,
      maxLength: 10,
    }),
    runs: 100,
    fixedSeeds: [119],
    fixed: [{ name: "split plan tag", history: ["<proposed_", "plan>\nWork", "\n</proposed_plan>"] }],
  },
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
