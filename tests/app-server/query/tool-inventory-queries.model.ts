// Overlap inventory reads for separate threads. Each caller should see the registrations belonging to its
// own requested thread in either completion order.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Each thread receives its own MCP registrations, including when another panel's overlapping read completes first. Opening the inventory again after login shows the newly authorized list, even if the server goes offline immediately after its reply. Opening the status view shows the selected thread’s providers and installed plugins, including when returning to a previously viewed thread. Thread-scoped startup failures distinguish same-named registrations in different environments, belong to the affected conversation and remain visible when an older inventory read finishes.",
  authority: "Thread-scoped MCP status and independent panel diagnostics",
  limits:
    "Two threads with different servers, both completion orders, switching and reopening the status view, and an OAuth login or startup failures before or during a refresh for two environments in one thread.",
};

export function expectedHistory(first: string) {
  if (first === "open, switch and reopen the status view")
    return ["writing", "research", "writing"].map((thread) => ({
      checkpoint: `show ${thread}`,
      value: { servers: [thread], pluginsLoaded: true },
    }));
  if (first === "OAuth between on-demand reads")
    return [
      { checkpoint: "open inventory", value: { servers: ["expired"], error: null } },
      { checkpoint: "reopen after login", value: { servers: ["authorized"], error: null } },
    ];
  if (first.startsWith("startup failure")) {
    const warnings = ["desktop", "remote"].map((environmentId) => ({
      name: "notes",
      connectionStatus: "failed",
      environmentId,
      message: environmentId === "desktop" ? "Desktop login expired" : "Remote login expired",
      authenticationIssue: "reauthenticationRequired",
    }));
    return [
      { checkpoint: "failure reported", value: [warnings, []] },
      { checkpoint: "inventory refreshed", value: [first.endsWith("during refresh") ? warnings : [], []] },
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
    "OAuth between on-demand reads",
    "startup failure before refresh",
    "startup failure during refresh",
    "open, switch and reopen the status view",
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
