import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedReference(turnBytes: number[]) {
  const first = turnBytes.findIndex((_, index) => {
    const suffix = turnBytes.slice(index);
    return suffix.reduce((total, bytes) => total + bytes, suffix.length - 1) <= 18_000;
  });
  const complete = first < 0 ? [] : turnBytes.slice(first).map((_, offset) => first + offset + 1);
  return {
    included: first < 0 ? [turnBytes.length] : complete,
    complete,
    truncated: first < 0,
    withinBudget: true,
  };
}

export const definition = {
  id: "reference.dialogue-budget",
  law: {
    statement:
      "Keep the newest complete turns that fit in 18,000 UTF-8 bytes, counting the separators between them. Truncate the newest turn if it alone exceeds the budget.",
    authority: "Panel's /refer dialogue budget",
    limits: "One to three turns measured after formatting. The reference header is outside the dialogue budget.",
  },
  histories: [[18_000], [18_001], [8_999, 9_000], [9_000, 9_000], [30, 8_999, 9_000]],
  model: expectedReference,
  check: (_, trace, expected) => differs("dialogue", "budget", trace, [{ checkpoint: "dialogue", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "two full turns exceed the limit by their separator",
      law: "budget",
      history: { enumerated: 3 },
      corrupt: () => [{ checkpoint: "dialogue", value: { included: [1, 2], complete: [1, 2], truncated: false, withinBudget: false } }],
    },
  ],
} satisfies OracleDefinition<number[]>;
