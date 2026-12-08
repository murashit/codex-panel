// Independent tool sources can refresh at different times while the diagnostics view stays open.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

type Source = "plugins" | "mcp";
export const definition = {
  id: "inventory.partial-refresh",
  law: {
    statement:
      "A partial refresh shows the new inventory from the successful source and the previous inventory and error from the failed source. A successful retry updates both lists and clears the error.",
    authority: "Maintainer-approved tool inventory refresh and recovery in the panel diagnostics.",
    limits: "One open conversation, installed plugins and MCP registrations, with either source failing on the second read.",
  },
  histories: ["plugins", "mcp"] as Source[],
  model: (failure: Source) => [
    { checkpoint: "opened", value: { plugin: "plugin-1", mcp: "server-1", errors: [] } },
    {
      checkpoint: "partially refreshed",
      value: {
        plugin: failure === "plugins" ? "plugin-1" : "plugin-2",
        mcp: failure === "mcp" ? "server-1" : "server-2",
        errors: [failure],
      },
    },
    { checkpoint: "retried", value: { plugin: "plugin-3", mcp: "server-3", errors: [] } },
  ],
  check: (_, trace, expected) => differs("display", "independent sources", trace, expected) ?? pass,
  calibrations: [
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
