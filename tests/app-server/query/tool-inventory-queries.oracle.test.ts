import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { AppServerToolInventoryQueries } from "../../../src/app-server/query/tool-inventory-queries";
import { queryScopeWithHandlers } from "./query-scope-fixture";
import { definition } from "./tool-inventory-queries.model";

oracleProperty({
  ...definition,
  owns: ["src/app-server/query/tool-inventory-queries.ts"],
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
});
