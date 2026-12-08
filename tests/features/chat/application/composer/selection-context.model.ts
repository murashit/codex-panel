// Reorder captures from the same file with overlapping text. Their original excerpts identify the correct
// references even when their displayed prefixes collide.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "Distinct captures survive rearrangement; damaged citation labels never select another source. Identical editor excerpts retain their original paragraph after reordering. Reading view keeps a known source section when the same section is selected again; a capture with uncertain provenance cannot claim another paragraph’s coordinates.",
  authority: "Composer selection reference contract",
  limits:
    "Two to six excerpts from one note, a second note with the same name, and identical text selected in two editor paragraphs and in Reading view.",
};

type CaptureHistory = { prefix: string; endings: string[] } | "paragraph provenance";
export function expectedExcerpts(history: CaptureHistory) {
  if (history === "paragraph provenance")
    return [
      { checkpoint: "reordered paragraphs", value: { locations: ["20:1-20:10", "2:1-2:10"], intact: true, order: true } },
      {
        checkpoint: "selecting the same paragraph again",
        value: { locations: ["20:1-20:10", "2:1-2:10", "20:1-20:10"], intact: true, order: true },
      },
      { checkpoint: "after capturing in Reading view", value: { locations: ["20:1-20:10", null], intact: true, order: true } },
      { checkpoint: "after selecting in the editor again", value: { locations: [null, "2:1-2:10"], intact: true, order: true } },
      { checkpoint: "Reading view reselects a known section", value: { locations: ["12–15", "12–15"], intact: true, order: true } },
      { checkpoint: "Reading view selects the text without a known section", value: { locations: [null], intact: true, order: true } },
      { checkpoint: "Reading view repeats an unlocated selection", value: { locations: [null, null], intact: true, order: true } },
    ];
  const { prefix, endings } = history;
  const excerpts = [
    { path: "Other/Note.md", text: prefix + endings[0] },
    ...endings.map((text) => ({ path: "Note.md", text: prefix + text })).reverse(),
  ];
  return [
    {
      checkpoint: "selected sources in sent message",
      value: { paths: ["Note.md"], excerpts: excerpts.slice(1) },
    },
    { checkpoint: "matches", value: excerpts },
  ];
}

const suffix = fc.string({ unit: fc.constantFrom('"', "a", "b", "r", " ", "\n", "\t", "…", "😀"), maxLength: 8 });

export const definition = {
  id: "composer.citation-identity",
  law,
  histories: {
    arbitrary: fc.oneof(
      { weight: 1, arbitrary: fc.constant("paragraph provenance" as const) },
      {
        weight: 30,
        arbitrary: fc.record({
          prefix: fc.constantFrom("foo", "x".repeat(60)),
          endings: fc.uniqueArray(suffix, { minLength: 2, maxLength: 6 }),
        }),
      },
    ),
    states: ["one capture prefixes another"],
    constructed: [
      {
        name: "one capture prefixes another",
        enters: ["one capture prefixes another"],
        build: (history) => ({
          prefix: typeof history === "string" ? "foo" : history.prefix,
          endings: [
            "",
            "a",
            ...(typeof history === "string" ? [] : history.endings).filter((text) => text !== "" && text !== "a").slice(0, 4),
          ],
        }),
      },
    ],
    runs: 100,
    fixedSeeds: [2345],
    fixed: [
      { name: "shortest first", history: { prefix: "foo", endings: ["", '"bar'] } },
      { name: "editor paragraphs and Reading view", history: "paragraph provenance" as const },
      { name: "shortest last", history: { prefix: "foo", endings: ['"bar', ""] } },
    ],
  },
  reached: (history) =>
    typeof history !== "string" && history.endings.some((a) => history.endings.some((b) => a !== b && b.startsWith(a)))
      ? ["one capture prefixes another"]
      : [],
  model: expectedExcerpts,
  check: (_, trace, expected) => differs("citations", "identity", trace, expected) ?? pass,
  calibrations: [
    {
      name: "earlier excerpt mistaken for later capture",
      law: "identity",
      history: { fixed: "shortest first" },
      corrupt: (trace) => [
        ...trace.slice(0, 1),
        {
          checkpoint: "matches",
          value: [
            { path: "Note.md", text: "foo" },
            { path: "Note.md", text: 'foo"bar' },
            { path: "Note.md", text: "foo" },
          ],
        },
      ],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedExcerpts>[0]>;
