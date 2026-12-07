import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "./support/oracle-definition";

export function expectedRename() {
  return [
    { checkpoint: "notification", value: "After" },
    { checkpoint: "settled", value: ["After", "Codex: After"] },
  ];
}

export const definition = {
  id: "runtime.confirmed-rename",
  law: {
    statement:
      "A confirmed rename remains visible in the catalog and reopened panel even when an older captured resume reply arrives later.",
    authority: "docs/design.md — successful actions are visible wherever the thread appears",
    limits: "Two delivery orders with one captured RPC response and one rename notification.",
  },
  histories: [true, false],
  model: expectedRename,
  check: (_, trace, expected) => differs("confirmed name", "rename", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale resume rolls back visible name",
      law: "rename",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "settled", value: ["Before", "Codex: Before"] }],
    },
  ],
} satisfies OracleDefinition;
