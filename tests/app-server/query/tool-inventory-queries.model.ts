import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export function expectedHistory(last: string) {
  return [{ checkpoint: "reads", value: [1, Array.from(new Set(["thread-a", last]))] }];
}

export const definition = {
  id: "inventory.thread-scope",
  law: {
    statement: "Plugin inventory is shared and MCP status reads coalesce per thread.",
    authority: "Tool inventory query cache scope",
    limits: "Overlapping reads of one thread and a later read of the same or another thread.",
  },
  histories: ["thread-a", "thread-b"],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "inventory.thread-scope", trace, expected) ?? pass,
  calibrations: [
    {
      name: "duplicate read started",
      law: "inventory.thread-scope",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "reads", value: [2, ["thread-a", "thread-a"]] }],
    },
  ],
} satisfies OracleDefinition<string>;
