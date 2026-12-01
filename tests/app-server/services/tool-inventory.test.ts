import { describe, expect, it, vi } from "vitest";

import { readMcpServerInventory } from "../../../src/app-server/services/tool-inventory";

describe("tool inventory", () => {
  it("loads lightweight status pages and derives app ids only for the Codex apps server", async () => {
    const apps = {
      ...mcpServerStatus("codex_apps"),
      tools: {
        github_key: { name: "github.fetch_issue", inputSchema: {} },
        "github.fetch_pr": { name: "github.fetch_pr", inputSchema: {} },
        // Some status payloads expose a tool name only as its map key.
        "apple_music.get-track": {},
        malformed_tool: { name: "malformed_tool", inputSchema: {} },
      },
    };
    const github = {
      ...mcpServerStatus("github"),
      authStatus: "notLoggedIn",
      runtimeStatus: "authenticationRequired",
      tools: { "github.fetch_issue": { name: "github.fetch_issue", inputSchema: {} } },
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce({ data: [apps], nextCursor: "next" })
      .mockResolvedValueOnce({ data: [github], nextCursor: null });
    const result = await readMcpServerInventory({ request }, "thread");

    expect(request.mock.calls).toEqual([
      ["mcpServerStatus/list", { detail: "toolsAndAuthOnly", cursor: null, limit: 100, threadId: "thread" }],
      ["mcpServerStatus/list", { detail: "toolsAndAuthOnly", cursor: "next", limit: 100, threadId: "thread" }],
    ]);
    expect(result.servers).toEqual([
      expect.objectContaining({ name: "codex_apps", connectionStatus: "connected", toolCount: 4, codexAppIds: ["apple_music", "github"] }),
      {
        name: "github",
        environmentId: null,
        authStatus: "notLoggedIn",
        toolCount: 1,
        toolDiscoveryFailed: false,
        connectionStatus: "authenticationRequired",
        codexAppIds: [],
      },
    ]);
  });
});

function mcpServerStatus(name: string) {
  return {
    name,
    runtimeStatus: "connected",
    serverInfo: null,
    tools: {},
    toolsError: null,
    resources: [],
    resourceTemplates: [],
    authStatus: "oAuth",
  };
}
