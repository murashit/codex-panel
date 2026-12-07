import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedHistory() {
  return [
    { checkpoint: "running", value: [true, [["日本語"]]] },
    { checkpoint: "stopped", value: [false, [["日本語"], ["partial"]], 1] },
  ];
}

export const definition = {
  id: "transport.stderr",
  law: {
    statement: "Each complete stderr line is emitted once across byte boundaries. Stopping flushes a nonempty trailing line exactly once.",
    authority: "Stdio transport log delivery contract",
    limits: "Every split of a multibyte line and one partial trailing line.",
  },
  histories: Array.from({ length: 18 }, (_, index) => index),
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "transport.stderr", trace, expected) ?? pass,
  calibrations: [
    {
      name: "partial stderr delivered before stop",
      law: "transport.stderr",
      history: { enumerated: 0 },
      corrupt: (t) => [{ checkpoint: "running", value: [true, [["日本語"], ["partial"]]] }, ...t.slice(1)],
    },
  ],
} satisfies OracleDefinition<number>;
