// After appending content, the bottom moves by its height. A reader who scrolled away should keep the
// previous offset regardless of the scrolling API.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "A pinned reader follows new content. A reader who has scrolled away keeps the same line in view when new content is appended or the last page of older history replaces the load-older control.",
  authority: "docs/design.md — preserve the reader’s place",
  limits: "Two append heights and both reading modes, plus a final history page either taller or shorter than the control it replaces.",
};

type ScrollHistory = { kind: "append"; height: number; pinned: boolean } | { kind: "last page"; height: number };
export function expectedHistory(history: ScrollHistory) {
  if (history.kind === "last page")
    return [
      { checkpoint: "reading the current response", value: -28 },
      { checkpoint: "after the final page of older history", value: -28 },
    ];
  const { height, pinned } = history;
  return [
    { checkpoint: "pinned", value: 200 },
    { checkpoint: "append", value: pinned ? 200 + height : 80 },
  ];
}

export const definition = {
  id: "stream.viewport",
  law,
  histories: [
    ...[120, 180].flatMap((height) => [true, false].map((pinned) => ({ kind: "append" as const, height, pinned }))),
    ...[20, 180].map((height) => ({ kind: "last page" as const, height })),
  ],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "stream.viewport", trace, expected) ?? pass,
  calibrations: [
    {
      name: "the final history page shifts the response away from the current reading position",
      law: "stream.viewport",
      history: { enumerated: 5 },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "after the final page of older history" ? { ...entry, value: 112 } : entry)),
    },
    {
      name: "unpinned reader forced to bottom",
      law: "stream.viewport",
      history: { enumerated: 1 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "append", value: 320 }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
