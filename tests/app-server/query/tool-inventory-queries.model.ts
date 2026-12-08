// Overlap inventory reads for separate threads. Each caller should see the registrations belonging to its
// own requested thread in either completion order.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Each thread receives its own MCP registrations, including when another panel's overlapping read completes first. A new startup failure belongs to that conversation and remains visible when an older inventory read finishes.",
  authority: "Thread-scoped MCP status and independent panel diagnostics",
  limits:
    "Two threads with different servers, both completion orders and an OAuth login or a scoped startup failure before or during a refresh.",
};

export function expectedHistory(first: string) {
  if (first.startsWith("startup failure")) {
    const warning = {
      name: "notes",
      connectionStatus: "failed",
      message: "Sign in again",
      authenticationIssue: "reauthenticationRequired",
    };
    return [
      { checkpoint: "failure reported", value: [[warning], []] },
      { checkpoint: "inventory refreshed", value: [first.endsWith("during refresh") ? [warning] : [], []] },
    ];
  }
  const panels = (writing: string) => [writing, "research"].map((name) => ({ inventory: [name], registrations: [name] }));
  if (first.startsWith("OAuth")) return [{ checkpoint: "after login", value: panels("authorized") }];
  const other = first === "writing" ? "research" : "writing";
  return [
    { checkpoint: "first result", value: [first] },
    { checkpoint: "second result", value: [other] },
    { checkpoint: "both panels", value: panels("writing") },
  ];
}
export const definition = {
  id: "inventory.thread-scope",
  law,
  histories: [
    "writing",
    "research",
    "OAuth during read",
    "OAuth after read",
    "startup failure before refresh",
    "startup failure during refresh",
  ],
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
