import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { SelectionContextSnapshot } from "../../../../../src/features/chat/application/composer/context-references";
import { captureSelectionContext, selectionContextMatches } from "../../../../../src/features/chat/application/composer/selection-context";
import { reading } from "./selection-context.fixture";
import { expectedExcerpts } from "./selection-context.model";

const suffix = fc.string({ unit: fc.constantFrom('"', "a", "b", "r", " ", "\n", "\t", "…", "😀"), maxLength: 8 });

oracleProperty({
  id: "composer.citation-identity",
  owns: ["src/features/chat/application/composer/selection-context.ts"],
  law: {
    statement: "Distinct captures survive rearrangement; damaged citation labels never select another source.",
    authority: "Composer selection reference contract",
    limits: "Up to six distinct excerpts from one source with common prefixes.",
  },
  histories: {
    arbitrary: fc.record({
      prefix: fc.constantFrom("foo", "x".repeat(60)),
      endings: fc.uniqueArray(suffix, { minLength: 2, maxLength: 6 }),
    }),
    runs: 100,
    fixedSeeds: [2345],
    fixed: [
      { name: "shortest first", history: { prefix: "foo", endings: ["", '"bar'] } },
      { name: "shortest last", history: { prefix: "foo", endings: ['"bar', ""] } },
    ],
  },
  model: expectedExcerpts,
  driver({ prefix, endings }, observe) {
    const snapshots: SelectionContextSnapshot[] = [];
    for (const ending of endings) snapshots.push(captureSelectionContext(reading(prefix + ending), snapshots));
    const reversed = [...snapshots].reverse();
    const draft = reversed.map(({ marker }) => `${marker}\n${marker.slice(0, -1)}`).join("\n");

    observe(
      "matches",
      selectionContextMatches(draft, snapshots).map(({ snapshot }) => snapshot.reference.text),
    );
  },
  check: (_, trace, expected) => differs("citations", "identity", trace, [{ checkpoint: "matches", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "earlier excerpt mistaken for later capture",
      law: "identity",
      history: { fixed: "shortest first" },
      corrupt: () => [{ checkpoint: "matches", value: ["foo", "foo"] }],
    },
  ],
});
