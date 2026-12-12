import type { McpServerStatusSummary, ToolInventoryPlugin } from "../../domain/runtime/tool-inventory";
import { mcpServerStatusSummariesFromStatuses, toolInventoryPluginsFromInstalledResponse } from "../protocol/tool-inventory";
import { collectCursorPages } from "./cursor-pages";
import type { AppServerRequestClient } from "./request-client";

export async function readInstalledPluginInventory(
  client: AppServerRequestClient,
  cwd: string,
  signal?: AbortSignal,
): Promise<readonly ToolInventoryPlugin[]> {
  signal?.throwIfAborted();
  const response = await client.request("plugin/installed", { cwds: [cwd] });
  signal?.throwIfAborted();
  return toolInventoryPluginsFromInstalledResponse(response);
}

export function readMcpServerInventory(
  client: AppServerRequestClient,
  threadId: string | null,
  signal?: AbortSignal,
): Promise<readonly McpServerStatusSummary[]> {
  return collectCursorPages(async (cursor) => {
    signal?.throwIfAborted();
    const response = await client.request("mcpServerStatus/list", {
      detail: "toolsAndAuthOnly",
      cursor,
      limit: 100,
      ...(threadId ? { threadId } : {}),
    });
    signal?.throwIfAborted();
    return { ...response, data: mcpServerStatusSummariesFromStatuses(response.data) };
  }, "MCP server status list");
}
