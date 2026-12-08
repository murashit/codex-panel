// After appending content, the bottom moves by its height. A reader who scrolled away should keep the
// previous offset regardless of the scrolling API.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement: "A pinned reader follows new content; scrolling away preserves the reading position.",
  authority: "docs/design.md — preserve the reader’s place",
  limits: "Two append heights and both reading modes.",
};

export function expectedHistory({ height, pinned }: { height: number; pinned: boolean }) {
  return [
    { checkpoint: "pinned", value: 200 },
    { checkpoint: "append", value: pinned ? 200 + height : 80 },
  ];
}

export const definition = {
  id: "stream.viewport",
  law,
  histories: [120, 180].flatMap((height) => [true, false].map((pinned) => ({ height, pinned }))),
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "stream.viewport", trace, expected) ?? pass,
  calibrations: [
    {
      name: "unpinned reader forced to bottom",
      law: "stream.viewport",
      history: { enumerated: 1 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "append", value: 320 }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
