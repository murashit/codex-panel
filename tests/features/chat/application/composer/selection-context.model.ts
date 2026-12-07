import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedExcerpts({ prefix, endings }: { prefix: string; endings: string[] }) {
  return endings.map((text) => prefix + text).reverse();
}

const suffix = fc.string({ unit: fc.constantFrom('"', "a", "b", "r", " ", "\n", "\t", "…", "😀"), maxLength: 8 });

export const definition = {
  id: "composer.citation-identity",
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
  check: (_, trace, expected) => differs("citations", "identity", trace, [{ checkpoint: "matches", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "earlier excerpt mistaken for later capture",
      law: "identity",
      history: { fixed: "shortest first" },
      corrupt: () => [{ checkpoint: "matches", value: ["foo", "foo"] }],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedExcerpts>[0]>;
