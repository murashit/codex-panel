import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export const stderrText = "日本語\nsecond line\npartial";

export function expectedHistory() {
  return [
    { checkpoint: "running", value: [true, [["日本語"], ["second line"]]] },
    { checkpoint: "stopped", value: [false, [["日本語"], ["second line"], ["partial"]], 1] },
  ];
}

export const definition = {
  id: "transport.stderr",
  law: {
    statement: "Each complete stderr line is emitted once across byte boundaries. Stopping flushes a nonempty trailing line exactly once.",
    authority: "Stdio transport log delivery contract",
    limits: "Every byte split of two complete lines (one multibyte) and a partial trailing line.",
  },
  histories: Array.from({ length: Buffer.byteLength(stderrText) + 1 }, (_, index) => index),
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "transport.stderr", trace, expected) ?? pass,
  calibrations: [
    {
      name: "second complete line in one chunk is lost",
      law: "transport.stderr",
      history: { enumerated: 0 },
      corrupt: () => [
        { checkpoint: "running", value: [true, [["日本語"]]] },
        { checkpoint: "stopped", value: [false, [["日本語"], ["partial"]], 1] },
      ],
    },
    {
      name: "partial stderr delivered before stop",
      law: "transport.stderr",
      history: { enumerated: 0 },
      corrupt: (t) => [{ checkpoint: "running", value: [true, [["日本語"], ["second line"], ["partial"]]] }, ...t.slice(1)],
    },
  ],
} satisfies OracleDefinition<number>;
