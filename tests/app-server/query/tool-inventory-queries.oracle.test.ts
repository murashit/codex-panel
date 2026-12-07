import { oracleProperty } from "@tanstack/oracles";
import { AppServerToolInventoryQueries } from "../../../src/app-server/query/tool-inventory-queries";
import { deferred } from "../../support/async";
import { queryScopeWithHandlers } from "./query-scope-fixture";
import { definition } from "./tool-inventory-queries.model";

oracleProperty({
  ...definition,
  owns: ["src/app-server/query/tool-inventory-queries.ts"],
  async driver(first, observe) {
    const page = (name: string) => ({ data: [{ name, tools: {}, resources: [], resourceTemplates: [] }], nextCursor: null });
    const replies = { writing: deferred<ReturnType<typeof page>>(), research: deferred<ReturnType<typeof page>>() };
    const scope = queryScopeWithHandlers({
      "plugin/installed": async () => ({ marketplaces: [], marketplaceLoadErrors: [] }),
      "mcpServerStatus/list": async (params) => {
        const { threadId } = params as { threadId: keyof typeof replies };
        return replies[threadId].promise;
      },
    });
    try {
      const queries = new AppServerToolInventoryQueries(scope);
      const reading = { writing: queries.ensure("writing"), research: queries.ensure("research") };
      const order = first === "writing" ? (["writing", "research"] as const) : (["research", "writing"] as const);
      const [a, b] = order;
      replies[a].resolve(page(a));
      observe(
        "first result",
        (await reading[a]).mcpServers?.map((server) => server.name),
      );
      replies[b].resolve(page(b));
      observe(
        "second result",
        (await reading[b]).mcpServers?.map((server) => server.name),
      );
      observe(
        "both panels",
        ["writing", "research"].map((id) => queries.snapshot(id)?.mcpServers?.map((server) => server.name)),
      );
    } finally {
      scope.dispose();
    }
  },
});
