/**
 * Plugin and MCP reads recover independently. A failure exposes the error alongside the last successful
 * inventory.
 *
 * ```ts
 * queries.refresh("thread") // → a plugin failure still allows new MCP tools to appear
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { AppServerToolInventoryQueries } from "../../../src/app-server/query/tool-inventory-queries";
import type { ToolInventorySnapshot } from "../../../src/domain/runtime/tool-inventory";
import { toolInventoryDiagnosticSections } from "../../../src/features/chat/ui/runtime/tool-inventory";
import { definition } from "./inventory-refresh.model";
import { queryScopeWithHandlers } from "./query-scope-fixture";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/query/tool-inventory-queries.ts",
    "src/app-server/services/tool-inventory.ts#readInstalledPluginInventory",
    "src/app-server/services/tool-inventory.ts#readMcpServerInventory",
    "src/features/chat/ui/runtime/tool-inventory.ts#pluginRows",
    "src/features/chat/ui/runtime/tool-inventory.ts#mcpToolProviderRows",
  ],
  async driver(failure, observe) {
    let round = 1;
    const scope = queryScopeWithHandlers({
      "plugin/installed": async () => ({
        marketplaces: [
          {
            name: "local",
            path: "/marketplace.json",
            plugins: [
              {
                id: "notes@local",
                name: `plugin-${String(round)}`,
                installed: true,
                enabled: true,
                availability: "AVAILABLE",
                interface: null,
                localVersion: "1",
                source: { type: "local", path: "/plugins/notes" },
              },
            ],
          },
        ],
        marketplaceLoadErrors: round === 2 && failure === "plugins" ? [{ marketplacePath: "/other.json", message: "plugins offline" }] : [],
      }),
      "mcpServerStatus/list": async (params) => {
        const lastPage = (params as { cursor: string | null }).cursor === "next";
        if (lastPage && round === 2 && failure === "mcp") throw new Error("mcp offline");
        return {
          data: [{ name: `server-${String(round)}-${lastPage ? "west" : "east"}`, tools: {}, resources: [], resourceTemplates: [] }],
          nextCursor: lastPage ? null : "next",
        };
      },
    });
    const queries = new AppServerToolInventoryQueries(scope);
    let visible: ToolInventorySnapshot | null = null;
    const unwatch = queries.observe("thread", (snapshot) => {
      visible = snapshot;
    });
    const read = () => {
      const sections = toolInventoryDiagnosticSections(visible, {
        value: [],
        probe: { status: "unknown", message: null, summary: null, checkedAt: null },
      });
      const rows = sections.flatMap((section) => section.rows);
      return {
        plugin: rows.find((row) => row.label.startsWith("plugin-"))?.label ?? null,
        mcp: rows
          .filter((row) => row.label.startsWith("server-"))
          .map((row) => row.label)
          .sort(),
        errors: ["plugins", "mcp"].filter((source) => rows.some((row) => row.level === "error" && row.value.includes(`${source} offline`))),
      };
    };
    try {
      await queries.ensure("thread");
      observe("opened", read());
      round++;
      await queries.refresh("thread");
      observe("partially refreshed", read());
      round++;
      await queries.refresh("thread");
      observe("retried", read());
    } finally {
      unwatch();
      scope.dispose();
    }
  },
});
