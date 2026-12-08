// A restored thread can already have a confirmed name. That fact determines whether it is eligible for
// automatic naming.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

const law = {
  statement: "Restoring a thread permits automatic naming only when it has no confirmed title.",
  authority: "Manual titles survive archival and restoration.",
  limits: "One thread, a confirmed name or cleared name, with naming requested before and after restoration.",
};

export type TitleHistory = "keep manual" | "clear by rename" | "clear by upsert";

export function expectedRenames(history: TitleHistory) {
  const idle = { generations: 0, writes: [] };
  return [
    { checkpoint: "named", value: idle },
    { checkpoint: "archived", value: idle },
    { checkpoint: "restored", value: history === "keep manual" ? idle : { generations: 1, writes: [["thread", "Generated"]] } },
  ];
}

export const definition = {
  id: "title.restored-eligibility",
  law,
  histories: ["keep manual", "clear by rename", "clear by upsert"] satisfies TitleHistory[],
  model: expectedRenames,
  check: (_, trace, expected) => differs("writes", "eligibility", trace, expected) ?? pass,
  calibrations: [
    {
      name: "restoration overwrites a manual title",
      history: { enumerated: 0 },
      law: "eligibility",
      corrupt: (trace) => [...trace.slice(0, -1), { checkpoint: "restored", value: { generations: 1, writes: [["thread", "Generated"]] } }],
    },
  ],
} satisfies OracleDefinition<TitleHistory>;
