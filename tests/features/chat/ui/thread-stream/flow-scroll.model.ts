import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory({ height, pinned }: { height: number; pinned: boolean }) {
  return [
    { checkpoint: "pinned", value: [200, false] },
    { checkpoint: "append", value: [pinned ? 200 + height : 80, false] },
  ];
}

export const definition = {
  id: "stream.viewport",
  law: {
    statement: "A pinned reader follows new content; scrolling away preserves the reading position.",
    authority: "docs/design.md — preserve the reader’s place",
    limits: "Two append heights and both reading modes.",
  },
  histories: [120, 180].flatMap((height) => [true, false].map((pinned) => ({ height, pinned }))),
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "stream.viewport", trace, expected) ?? pass,
  calibrations: [
    {
      name: "unpinned reader forced to bottom",
      law: "stream.viewport",
      history: { enumerated: 1 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "append", value: [320, false] }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
