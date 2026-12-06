import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import { AppServerToolInventoryQueries } from "../../../src/app-server/query/tool-inventory-queries";
import { queryScopeWithHandlers } from "./query-scope-fixture";
import { expectedHistory } from "./tool-inventory-queries.model";

oracleProperty({
  id: "inventory.thread-scope",
  owns: ["src/app-server/query/tool-inventory-queries.ts"],
  law: {
    statement: "Plugin inventory is shared and MCP status reads coalesce per thread.",
    authority: "Tool inventory query cache scope",
    limits: "Overlapping reads of one thread and a later read of the same or another thread.",
  },
  histories: ["thread-a", "thread-b"],
  model: expectedHistory,
  async driver(history, observe) {
    const plugins = vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] });
    const mcpServers = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
    const scope = queryScopeWithHandlers({
      "plugin/installed": plugins,
      "mcpServerStatus/list": mcpServers,
    });
    const queries = new AppServerToolInventoryQueries(scope);

    await Promise.all([queries.ensure("thread-a"), queries.ensure("thread-a")]);

    await queries.ensure(history);
    observe("reads", [plugins.mock.calls.length, mcpServers.mock.calls.map(([params]) => params.threadId)]);
    scope.dispose();
  },
  check: (_, trace, expected) => differs("trace", "inventory.thread-scope", trace, expected) ?? pass,
  calibrations: [
    {
      name: "duplicate read started",
      law: "inventory.thread-scope",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "reads", value: [2, ["thread-a", "thread-a"]] }],
    },
  ],
});
