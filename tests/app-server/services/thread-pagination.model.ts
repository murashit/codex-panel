// A cursor can lead through empty or entirely hidden pages. Collect interactive rows in server order and
// stop with an error if the cursor repeats.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement: "The catalog visits each cursor once, preserves the server order of visible interactive threads and reports cycles.",
  authority: "Thread listing contract",
  limits: "Two to eight sparse pages in active and archived inventories.",
};

export function expectedPages({ pages, archived }: { pages: string[][]; archived: boolean; cycleIndex: number }) {
  const visible = pages.flatMap((row, i) => row.flatMap((kind, j) => (kind === "interactive" ? [`thread-${i}-${j}`] : [])));
  return [false, true].flatMap((cycle) => [
    ...pages.map((_, i) => ({
      checkpoint: "request",
      value: ["thread/list", archived, "/vault", "recency_at", "desc", i ? `cursor-${i}` : null],
    })),
    { checkpoint: "result", value: [cycle ? "cycle" : visible, 0] },
  ]);
}

const page = fc.array(fc.constantFrom("interactive", "subagent", "ephemeral"), { maxLength: 5 });

export const definition = {
  id: "threads.visible-pagination",
  law,
  histories: {
    arbitrary: fc.record({ pages: fc.array(page, { minLength: 2, maxLength: 8 }), archived: fc.boolean(), cycleIndex: fc.nat() }),
    states: ["empty page before another visible thread"],
    constructed: [
      {
        name: "empty page before another visible thread",
        enters: ["empty page before another visible thread"],
        build: (history) => ({ ...history, pages: [...history.pages.slice(0, 6), [], ["interactive"]] }),
      },
    ],
    runs: 100,
    fixedSeeds: [224],
    fixed: [
      {
        name: "empty intermediate page",
        history: { pages: [["interactive"], [], ["subagent", "interactive"]], archived: true, cycleIndex: 0 },
      },
    ],
  },
  reached: (history) =>
    history.pages.some((page, i) => !page.length && history.pages.slice(i + 1).some((later) => later.includes("interactive")))
      ? ["empty page before another visible thread"]
      : [],
  model: expectedPages,
  check: (_, trace, expected) => differs("pages", "listing", trace, expected) ?? pass,
  calibrations: [
    { name: "sparse page terminates scan", law: "listing", history: { fixed: "empty intermediate page" }, corrupt: (t) => t.slice(0, 2) },
  ],
} as const satisfies OracleDefinition<Parameters<typeof expectedPages>[0]>;
