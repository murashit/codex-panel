import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedHistory(first: string) {
  const other = first === "writing" ? "research" : "writing";
  return [
    { checkpoint: "first result", value: [first] },
    { checkpoint: "second result", value: [other] },
    { checkpoint: "both panels", value: [["writing"], ["research"]] },
  ];
}
export const definition = {
  id: "inventory.thread-scope",
  law: {
    statement: "Each thread receives its own MCP registrations, including when another panel's overlapping read completes first.",
    authority: "Thread-scoped MCP status and independent panel diagnostics",
    limits: "Two threads with different servers, both completion orders.",
  },
  histories: ["writing", "research"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("inventory", "scope", trace, expected) ?? pass,
  calibrations: [
    {
      name: "second caller receives the first panel's registrations",
      law: "scope",
      history: { enumerated: 0 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "second result" ? { ...entry, value: ["writing"] } : entry)),
    },
  ],
} satisfies OracleDefinition<string>;
