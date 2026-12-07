import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedHistory() {
  return [
    { checkpoint: "dispose returned", value: 1 },
    { checkpoint: "disposed", value: [1, 0] },
  ];
}

export const definition = {
  id: "metadata.observer-lifetime",
  law: {
    statement: "Disposal releases observers exactly once and late resource settlement does not notify a retired listener.",
    authority: "Query scope and metadata observer contract",
    limits: "Late fulfillment and rejection.",
  },
  histories: [true, false],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "metadata.observer-lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "late metadata published",
      law: "metadata.observer-lifetime",
      history: { enumerated: 0 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "disposed" ? { ...entry, value: [1, 1] } : entry)),
    },
    {
      name: "disposal returns before releasing the observer",
      law: "metadata.observer-lifetime",
      history: { enumerated: 0 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "dispose returned" ? { ...entry, value: 0 } : entry)),
    },
  ],
} satisfies OracleDefinition;
