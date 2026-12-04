import { describe, expect, it, vi } from "vitest";
import { AppServerToolInventoryQueries } from "../../../src/app-server/query/tool-inventory-queries";
import { deferred } from "../../support/async";
import { queryScopeWithHandlers } from "./query-scope-fixture";

describe("tool inventory queries", () => {
  it("shares tool inventory requests and scopes MCP status by thread", async () => {
    const plugins = vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] });
    const mcpServers = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
    const scope = queryScopeWithHandlers({
      "plugin/installed": plugins,
      "mcpServerStatus/list": mcpServers,
    });
    const queries = new AppServerToolInventoryQueries(scope);

    await Promise.all([queries.ensure("thread-a"), queries.ensure("thread-a")]);
    await queries.ensure("thread-b");

    expect(plugins).toHaveBeenCalledOnce();
    expect(mcpServers).toHaveBeenCalledTimes(2);
    expect(mcpServers).toHaveBeenNthCalledWith(1, expect.objectContaining({ threadId: "thread-a" }));
    expect(mcpServers).toHaveBeenNthCalledWith(2, expect.objectContaining({ threadId: "thread-b" }));
  });

  it("keeps last-known-good tool inventory when independent refreshes fail", async () => {
    const plugins = vi
      .fn()
      .mockResolvedValueOnce({ marketplaces: [], marketplaceLoadErrors: [] })
      .mockRejectedValueOnce(new Error("plugins offline"));
    const mcpServers = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ name: "github", tools: {}, resources: [], resourceTemplates: [] }], nextCursor: null })
      .mockRejectedValueOnce(new Error("MCP offline"));
    const scope = queryScopeWithHandlers({
      "plugin/installed": plugins,
      "mcpServerStatus/list": mcpServers,
    });
    const queries = new AppServerToolInventoryQueries(scope);
    await queries.ensure("thread");

    const refreshed = await queries.refresh("thread");

    expect(refreshed.plugins).toEqual([]);
    expect(refreshed.mcpServers?.map((server) => server.name)).toEqual(["github"]);
    expect(refreshed.pluginsError).toBe("plugins offline");
    expect(refreshed.mcpError).toBe("MCP offline");
  });

  it("treats a partial plugin read as failure and preserves the last complete inventory until recovery", async () => {
    const partial = {
      marketplaces: [],
      marketplaceLoadErrors: [{ marketplacePath: "/marketplace.json", message: "permission denied" }],
    };
    const complete = {
      marketplaces: [
        {
          name: "local",
          path: "/marketplace.json",
          plugins: [
            {
              id: "notes@local",
              name: "notes",
              interface: null,
              localVersion: "1.0",
              installed: true,
              enabled: true,
              availability: "AVAILABLE",
              source: { type: "local", path: "/plugins/notes" },
            },
          ],
        },
      ],
      marketplaceLoadErrors: [],
    };
    const plugins = vi
      .fn()
      .mockResolvedValueOnce(partial)
      .mockResolvedValueOnce(complete)
      .mockResolvedValueOnce(partial)
      .mockResolvedValueOnce({ marketplaces: [], marketplaceLoadErrors: [] });
    const scope = queryScopeWithHandlers({
      "plugin/installed": plugins,
      "mcpServerStatus/list": vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    });
    const queries = new AppServerToolInventoryQueries(scope);

    const cold = await queries.ensure("thread");
    expect(cold.plugins).toBeNull();
    expect(cold.pluginsError).toContain("/marketplace.json: permission denied");
    const loaded = await queries.refresh("thread");
    expect(loaded.plugins?.map((plugin) => plugin.name)).toEqual(["notes"]);
    expect(loaded.pluginsError).toBeNull();
    const failed = await queries.refresh("thread");
    expect(failed.plugins).toEqual(loaded.plugins);
    expect(failed.pluginsError).toContain("permission denied");
    const recovered = await queries.refresh("thread");
    expect(recovered.plugins).toEqual([]);
    expect(recovered.pluginsError).toBeNull();
    scope.dispose();
  });

  it("revalidates only the observed thread-scoped MCP resource named by OAuth", async () => {
    const mcpServers = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
    const scope = queryScopeWithHandlers({
      "plugin/installed": vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] }),
      "mcpServerStatus/list": mcpServers,
    });
    const queries = new AppServerToolInventoryQueries(scope);
    const unsubscribe = queries.observe("thread-a", () => undefined);
    await queries.ensure("thread-a");
    expect(mcpServers).toHaveBeenCalledOnce();
    queries.handleMcpOauthLoginCompleted("thread-b");
    await Promise.resolve();
    expect(mcpServers).toHaveBeenCalledOnce();

    queries.handleMcpOauthLoginCompleted("thread-a");

    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledTimes(2));
    unsubscribe();
  });

  it("settles consecutive notification revalidations before publishing tool inventory", async () => {
    const stale = deferred<{ data: ReturnType<typeof mcpStatus>[]; nextCursor: null }>();
    const intermediate = deferred<{ data: ReturnType<typeof mcpStatus>[]; nextCursor: null }>();
    const finalRefresh = deferred<{ data: ReturnType<typeof mcpStatus>[]; nextCursor: null }>();
    const mcpServers = vi
      .fn()
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(intermediate.promise)
      .mockReturnValueOnce(finalRefresh.promise);
    const scope = queryScopeWithHandlers({
      "plugin/installed": vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] }),
      "mcpServerStatus/list": mcpServers,
    });
    const queries = new AppServerToolInventoryQueries(scope);
    const ensuring = queries.ensure("thread");
    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledOnce());

    queries.handleMcpOauthLoginCompleted("thread");
    stale.resolve({ data: [mcpStatus("stale")], nextCursor: null });
    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledTimes(2));
    queries.handleMcpOauthLoginCompleted("thread");
    intermediate.resolve({ data: [mcpStatus("intermediate")], nextCursor: null });
    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledTimes(3));
    let settled = false;
    void ensuring.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    finalRefresh.resolve({ data: [mcpStatus("final")], nextCursor: null });
    await expect(ensuring).resolves.toMatchObject({ mcpServers: [{ name: "final" }] });
    expect(queries.snapshot("thread")?.mcpServers?.map((server) => server.name)).toEqual(["final"]);
  });

  it("withholds cached registrations during revalidation and after a failed refresh", async () => {
    const oldPage = { data: [mcpStatus("old")], nextCursor: null };
    const nextPage = deferred<typeof oldPage>();
    const list = vi.fn().mockResolvedValueOnce(oldPage).mockReturnValueOnce(nextPage.promise).mockRejectedValueOnce(new Error("offline"));
    const scope = queryScopeWithHandlers({ "mcpServerStatus/list": list });
    const queries = new AppServerToolInventoryQueries(scope);
    const listener = vi.fn();
    const unsubscribe = queries.observeMcpRegistrations("thread", listener);
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith([expect.objectContaining({ name: "old" })]));
    unsubscribe();
    listener.mockClear();
    const stop = queries.observeMcpRegistrations("thread", listener);
    expect(listener.mock.calls.every(([value]) => value === null)).toBe(true);
    nextPage.resolve({ data: [mcpStatus("current")], nextCursor: null });
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith([expect.objectContaining({ name: "current" })]));
    await queries.refresh("thread");
    expect(listener).toHaveBeenLastCalledWith(null);
    stop();
  });

  it("keeps MCP startup diagnostics in the thread-scoped query until a successful refresh", async () => {
    const initial = deferred<{ data: ReturnType<typeof mcpStatus>[]; nextCursor: null }>();
    const mcpServers = vi
      .fn()
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValue({ data: [mcpStatus("github", "connected")], nextCursor: null });
    const scope = queryScopeWithHandlers({
      "plugin/installed": vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] }),
      "mcpServerStatus/list": mcpServers,
    });
    const queries = new AppServerToolInventoryQueries(scope);
    const failure = {
      environmentId: null,
      threadId: "thread-a",
      name: "github",
      status: "failed",
      error: "missing token",
      failureReason: "reauthenticationRequired",
    } as const;
    queries.handleMcpStartupStatusUpdated(failure);
    const ensuring = queries.ensure("thread-a");
    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledOnce());

    queries.handleMcpStartupStatusUpdated(failure);
    initial.resolve({ data: [mcpStatus("github", "connected")], nextCursor: null });
    await expect(ensuring).resolves.toMatchObject({
      mcpServers: [{ name: "github", connectionStatus: "connected" }],
      mcpDiagnostics: [{ name: "github", connectionStatus: "failed", message: "missing token" }],
    });
    expect(queries.snapshot("thread-b")).toMatchObject({ mcpServers: null, mcpDiagnostics: [] });

    queries.handleMcpStartupStatusUpdated({ ...failure, status: "ready", error: null, failureReason: null });
    expect(queries.snapshot("thread-a")?.mcpDiagnostics).toEqual([
      { name: "github", environmentId: null, connectionStatus: "connected", message: null, authenticationIssue: null },
    ]);
    await queries.refresh("thread-a");
    expect(queries.snapshot("thread-a")).toMatchObject({
      mcpServers: [{ name: "github", connectionStatus: "connected" }],
      mcpDiagnostics: [],
    });
  });

  it("refreshes only live MCP subscriptions after an app-list update", async () => {
    const plugins = vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] });
    const list = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
    const scope = queryScopeWithHandlers({ "plugin/installed": plugins, "mcpServerStatus/list": list });
    const queries = new AppServerToolInventoryQueries(scope);
    const closed = vi.fn();
    const live = vi.fn();
    const closeInventory = queries.observe("closed-panel", closed);
    const closeRegistrations = queries.observeMcpRegistrations("closed-registrations", closed);
    queries.observe("live", live);
    await Promise.all(["closed-panel", "closed-registrations", "live"].map((thread) => queries.ensure(thread)));

    closeInventory();
    closeRegistrations();
    closed.mockClear();
    plugins.mockClear();
    list.mockClear().mockResolvedValue({ data: [mcpStatus("updated")], nextCursor: null });
    queries.handleAppListUpdated();
    await vi.waitFor(() =>
      expect(live).toHaveBeenLastCalledWith(expect.objectContaining({ mcpServers: [expect.objectContaining({ name: "updated" })] })),
    );
    expect(closed).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalledWith(expect.objectContaining({ threadId: "closed-panel" }));
    expect(list).not.toHaveBeenCalledWith(expect.objectContaining({ threadId: "closed-registrations" }));
    expect(plugins).not.toHaveBeenCalled();
    scope.dispose();
  });

  it("projects global startup diagnostics into existing and future thread snapshots", async () => {
    const scope = queryScopeWithHandlers({
      "plugin/installed": vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] }),
      "mcpServerStatus/list": vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    });
    const queries = new AppServerToolInventoryQueries(scope);
    const observeDiagnostics = (thread: string, listener: (ids: (string | null)[] | undefined) => void) =>
      queries.observe(thread, (value) => listener(value?.mcpDiagnostics.map((item) => item.environmentId)));
    const first = vi.fn();
    const second = vi.fn();
    observeDiagnostics("thread-a", first);
    observeDiagnostics("thread-b", second);
    await Promise.all([queries.ensure("thread-a"), queries.ensure("thread-b")]);
    queries.handleMcpStartupStatusUpdated({
      environmentId: null,
      threadId: null,
      name: "github",
      status: "starting",
      error: null,
      failureReason: null,
    });
    queries.handleMcpStartupStatusUpdated({
      environmentId: "work",
      threadId: "thread-a",
      name: "github",
      status: "failed",
      error: "thread failure",
      failureReason: null,
    });

    await vi.waitFor(() => {
      expect(first).toHaveBeenLastCalledWith(expect.arrayContaining([null, "work"]));
      expect(second).toHaveBeenLastCalledWith([null]);
    });
    expect(second).not.toHaveBeenCalledWith(expect.arrayContaining(["work"]));
    expect(queries.snapshot("thread-future")?.mcpDiagnostics.map((item) => item.environmentId)).toEqual([null]);

    await queries.refresh("thread-a");
    expect(queries.snapshot("thread-a")?.mcpDiagnostics.map((item) => item.environmentId)).toEqual([null]);
    expect(queries.snapshot("thread-b")?.mcpDiagnostics.map((item) => item.environmentId)).toEqual([null]);

    await queries.refresh(null);
    expect(queries.snapshot("thread-a")?.mcpDiagnostics).toEqual([]);
    expect(queries.snapshot("thread-b")?.mcpDiagnostics).toEqual([]);
    scope.dispose();
  });
});

function mcpStatus(name: string, runtimeStatus: "connected" | "failed" = "connected") {
  return {
    name,
    tools: {},
    resources: [],
    resourceTemplates: [],
    authStatus: "oAuth" as const,
    runtimeStatus,
  };
}
