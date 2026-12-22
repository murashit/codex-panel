import { describe, expect, it, vi } from "vitest";
import { AppServerToolInventoryQueries } from "../../../src/app-server/query/tool-inventory-queries";
import { expectPending } from "../../support/async";
import { pendingReply, queryScopeWithHandlers, replies } from "./query-scope-fixture";

describe("tool inventory queries", () => {
  it("keeps last-known-good tool inventory when independent refreshes fail", async () => {
    const { queries } = inventoryFixture({
      mcpServers: replies({ data: [serverStatus("github")], nextCursor: null }, new Error("MCP offline")),
      plugins: replies(emptyPlugins(), new Error("plugins offline")),
    });
    await queries.ensure("thread");

    const refreshed = await queries.refresh("thread");

    expect(refreshed.plugins).toEqual([]);
    expect(refreshed.mcpServers?.map((server) => server.name)).toEqual(["github"]);
    expect(refreshed.pluginsError).toBe("plugins offline");
    expect(refreshed.mcpError).toBe("MCP offline");
  });

  it("reports the marketplace path instead of treating a partial first read as an empty inventory", async () => {
    const plugins = vi.fn().mockResolvedValue({
      marketplaces: [],
      marketplaceLoadErrors: [{ marketplacePath: "/marketplace.json", message: "permission denied" }],
    });
    const { queries } = inventoryFixture({ plugins });
    await expect(queries.ensure("thread")).resolves.toMatchObject({
      plugins: null,
      pluginsError: expect.stringContaining("/marketplace.json: permission denied"),
    });
  });

  it("revalidates only the observed thread-scoped MCP resource named by OAuth", async () => {
    const { queries, mcpServers } = inventoryFixture();
    const listener = vi.fn();
    const unsubscribe = queries.observe("thread-a", listener);
    expect(listener).toHaveBeenCalledOnce();
    await queries.ensure("thread-a");
    expect(mcpServers).toHaveBeenCalledOnce();
    queries.handleMcpOauthLoginCompleted("thread-b");
    await Promise.resolve();
    expect(mcpServers).toHaveBeenCalledOnce();

    queries.handleMcpOauthLoginCompleted("thread-a");

    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledTimes(2));
    unsubscribe();
  });

  it("releases the inventory when the initial listener throws", async () => {
    const { queries } = inventoryFixture();
    const failed = vi.fn(() => {
      throw new Error("Panel closed");
    });
    expect(() => queries.observe("thread", failed)).toThrow("Panel closed");
    await queries.refresh("thread");
    expect(failed).toHaveBeenCalledOnce();
  });

  it("joins a pending refresh instead of returning the previous inventory", async () => {
    const fresh = pendingReply(mcpPage("fresh"));
    const { queries } = inventoryFixture({ mcpServers: replies(mcpPage("old"), fresh) });
    await queries.ensure("thread");
    const refresh = queries.refresh("thread");
    const read = queries.ensure("thread");
    await expectPending(read);
    fresh.release();
    await refresh;
    await expect(read).resolves.toMatchObject({ mcpServers: [{ name: "fresh" }] });
  });

  it("settles consecutive notification revalidations before publishing tool inventory", async () => {
    const stale = pendingReply(mcpPage("stale"));
    const intermediate = pendingReply(mcpPage("intermediate"));
    const finalRefresh = pendingReply(mcpPage("final"));
    const { queries, mcpServers } = inventoryFixture({ mcpServers: replies(stale, intermediate, finalRefresh) });
    const ensuring = queries.ensure("thread");
    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledOnce());

    queries.handleMcpOauthLoginCompleted("thread");
    stale.release();
    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledTimes(2));
    queries.handleMcpOauthLoginCompleted("thread");
    intermediate.release();
    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledTimes(3));
    await expectPending(ensuring);

    finalRefresh.release();
    await expect(ensuring).resolves.toMatchObject({ mcpServers: [{ name: "final" }] });
    expect(queries.snapshot("thread")?.mcpServers?.map((server) => server.name)).toEqual(["final"]);
  });

  it("withholds cached registrations during revalidation and after a failed refresh", async () => {
    const nextPage = pendingReply(mcpPage("current"));
    const list = replies(mcpPage("old"), nextPage, new Error("offline"));
    const scope = queryScopeWithHandlers({ "mcpServerStatus/list": list });
    const queries = new AppServerToolInventoryQueries(scope);
    const listener = vi.fn();
    const unsubscribe = queries.observeMcpRegistrations("thread", listener);
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith([expect.objectContaining({ name: "old" })]));
    unsubscribe();
    listener.mockClear();
    const stop = queries.observeMcpRegistrations("thread", listener);
    expect(listener.mock.calls.every(([value]) => value === null)).toBe(true);
    nextPage.release();
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith([expect.objectContaining({ name: "current" })]));
    await queries.refresh("thread");
    expect(listener).toHaveBeenLastCalledWith(null);
    stop();
  });

  it("keeps an identical startup failure received during refresh until a later refresh succeeds", async () => {
    const initial = pendingReply(mcpPage("github"));
    const { queries, mcpServers } = inventoryFixture({ mcpServers: replies(initial).mockResolvedValue(mcpPage("github")) });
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
    initial.release();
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
    const { scope, queries, plugins, mcpServers: list } = inventoryFixture();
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
    list.mockClear().mockResolvedValue(mcpPage("updated"));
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
    const { scope, queries } = inventoryFixture();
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

function mcpPage(name: string) {
  return { data: [{ ...serverStatus(name), authStatus: "oAuth", runtimeStatus: "connected" }], nextCursor: null };
}

function emptyPlugins() {
  return { marketplaces: [], marketplaceLoadErrors: [] };
}

function inventoryFixture({
  mcpServers = vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
  plugins = vi.fn().mockResolvedValue(emptyPlugins()),
} = {}) {
  const scope = queryScopeWithHandlers({ "plugin/installed": plugins, "mcpServerStatus/list": mcpServers });
  return { scope, queries: new AppServerToolInventoryQueries(scope), plugins, mcpServers };
}

function serverStatus(name: string) {
  return { name, tools: {}, resources: [], resourceTemplates: [] };
}
