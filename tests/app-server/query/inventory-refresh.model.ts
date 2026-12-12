import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

type Source = "plugins" | "mcp";
export const definition = {
  id: "inventory.partial-refresh",
  law: {
    statement:
      "A partial refresh shows the new inventory from the successful source and the previous inventory and error from the failed source. A successful retry updates both lists and clears the error.",
    authority:
      "[Lists and preferences](design.md#lists-and-preferences). If the last MCP page fails while plugins refresh, keep the previous complete MCP inventory alongside the new plugins.",
    limits:
      "One open conversation, installed plugins and two pages of MCP registrations. On refresh the plugins or the final MCP page can fail.",
  },
  histories: ["plugins", "mcp"] as Source[],
  model: (failure: Source) => [
    { checkpoint: "opened", value: { plugin: "plugin-1", mcp: ["server-1-east", "server-1-west"], errors: [] } },
    {
      checkpoint: "partially refreshed",
      value: {
        plugin: failure === "plugins" ? "plugin-1" : "plugin-2",
        mcp: failure === "mcp" ? ["server-1-east", "server-1-west"] : ["server-2-east", "server-2-west"],
        errors: [failure],
      },
    },
    { checkpoint: "retried", value: { plugin: "plugin-3", mcp: ["server-3-east", "server-3-west"], errors: [] } },
  ],
  check: (_, trace, expected) => differs("display", "independent sources", trace, expected) ?? pass,
  calibrations: [
    {
      name: "the first page replaces the previous complete MCP inventory after the second page fails",
      law: "independent sources",
      history: { enumerated: 1 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "partially refreshed" ? { ...entry, value: { ...(entry.value as object), mcp: ["server-2-east"] } } : entry,
        ),
    },
    {
      name: "the error disappears while old plugins are still shown",
      law: "independent sources",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "partially refreshed" ? { ...entry, value: { ...(entry.value as object), errors: [] } } : entry,
        ),
    },
  ],
} satisfies OracleDefinition<Source>;
