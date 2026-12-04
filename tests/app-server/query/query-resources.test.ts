import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { onlineManager } from "@tanstack/query-core";
import { describe, expect, it, vi } from "vitest";
import type { AppServerClientAccess } from "../../../src/app-server/connection/client-access";
import {
  type CatalogHookMetadata,
  type CatalogModel,
  type CatalogSkillMetadata,
  hookItemsFromCatalogHooks,
} from "../../../src/app-server/protocol/catalog";
import { BUILT_IN_PINNED_THREAD_SECTION_ID } from "../../../src/app-server/protocol/thread";
import { AppServerMetadataQueries } from "../../../src/app-server/query/metadata-queries";
import { AppServerQueryScope } from "../../../src/app-server/query/query-scope";
import { ThreadCatalog } from "../../../src/app-server/query/thread-catalog-queries";
import { AppServerThreadGoalQueries } from "../../../src/app-server/query/thread-goal-queries";
import { AppServerToolInventoryQueries } from "../../../src/app-server/query/tool-inventory-queries";
import type { AppServerExecutionContext } from "../../../src/domain/runtime/execution-context";
import type { RuntimePermissionProfileSummary } from "../../../src/domain/runtime/permissions";
import type { RateLimitSnapshot } from "../../../src/domain/runtime/usage";
import type { ThreadGoal } from "../../../src/domain/threads/goal";
import type { Thread } from "../../../src/domain/threads/model";
import type { Thread as AppServerThread } from "../../../src/generated/app-server/v2/Thread";
import { deferred } from "../../support/async";
import { panelThreadFixture } from "../../support/panel-thread";
import { type ThreadListReader, threadCatalogFixture, threadListRecord } from "../../support/thread-catalog";
import { threadGoalFixture } from "../../support/thread-goal";

describe("app-server query resources", () => {
  it("shares thread goal reads and scopes them by thread", async () => {
    const reads = vi.fn().mockResolvedValue({ goal: null });
    const cache = cacheWithRequestHandlers({ "thread/goal/get": reads });
    const observed: (ThreadGoal | null)[] = [];

    const unsubscribeA = cache.threadGoalQueries.observe("thread-a", (goal) => observed.push(goal));
    const unsubscribeB = cache.threadGoalQueries.observe("thread-a", (goal) => observed.push(goal));
    cache.threadGoalQueries.observe("thread-b", () => undefined)();

    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
    expect(reads).toHaveBeenCalledWith({ threadId: "thread-a" });
    expect(reads).toHaveBeenCalledWith({ threadId: "thread-b" });
    await vi.waitFor(() => expect(observed.length).toBeGreaterThanOrEqual(2));
    expect(observed.every((goal) => goal === null)).toBe(true);
    unsubscribeA();
    unsubscribeB();
  });

  it("publishes exact goal notification transitions once", () => {
    const cache = cacheWithRequestHandlers({});
    const current = threadGoalFixture({ objective: "Current" });
    const next = threadGoalFixture({ objective: "Next", status: "paused", tokenBudget: 100, tokensUsed: 42, timeUsedSeconds: 12 });
    cache.threadGoalQueries.applyNotification({
      method: "thread/goal/updated",
      params: { threadId: "thread", turnId: null, goal: { ...current, createdAt: 1, updatedAt: 1 } },
    });
    const firstPanelChanges = vi.fn();
    const secondPanelChanges = vi.fn();
    const unsubscribeFirstPanel = cache.threadGoalQueries.observeChanges(firstPanelChanges);
    cache.threadGoalQueries.observeChanges(secondPanelChanges);
    const notification = {
      method: "thread/goal/updated",
      params: { threadId: "thread", turnId: null, goal: { ...next, createdAt: 1, updatedAt: 1 } },
    } as const;

    cache.threadGoalQueries.applyNotification(notification);
    expect(cache.threadGoalQueries.snapshot("thread")).toEqual(next);
    expect(firstPanelChanges).toHaveBeenCalledExactlyOnceWith("thread", current, next);
    expect(secondPanelChanges).toHaveBeenCalledExactlyOnceWith("thread", current, next);

    unsubscribeFirstPanel();
    firstPanelChanges.mockClear();
    secondPanelChanges.mockClear();
    cache.threadGoalQueries.applyNotification({
      method: "thread/goal/cleared",
      params: { threadId: "thread" },
    });
    expect(firstPanelChanges).not.toHaveBeenCalled();
    expect(secondPanelChanges).toHaveBeenCalledExactlyOnceWith("thread", next, null);
  });

  it.each([
    { notification: "updated", staleRead: "resolves" },
    { notification: "updated", staleRead: "rejects" },
    { notification: "cleared", staleRead: "resolves" },
  ] as const)(
    "keeps a goal $notification notification authoritative when its pending read $staleRead",
    async ({ notification, staleRead }) => {
      const pending = deferred<{ goal: ThreadGoal | null }>();
      const reads = vi.fn(() => pending.promise);
      const cache = cacheWithRequestHandlers({ "thread/goal/get": reads });
      const listener = vi.fn();
      const unsubscribe = cache.threadGoalQueries.observe("thread", listener);
      await vi.waitFor(() => expect(reads).toHaveBeenCalledOnce());
      const current = threadGoalFixture({ objective: "Current notification" });
      cache.threadGoalQueries.applyNotification(
        notification === "updated"
          ? {
              method: "thread/goal/updated",
              params: { threadId: "thread", turnId: null, goal: { ...current, createdAt: 1, updatedAt: 1 } },
            }
          : { method: "thread/goal/cleared", params: { threadId: "thread" } },
      );
      if (staleRead === "rejects") pending.reject(new Error("stale goal unavailable"));
      else pending.resolve({ goal: threadGoalFixture({ objective: "Stale read" }) });
      await nextEventLoopTurn();

      expect(cache.threadGoalQueries.snapshot("thread")).toEqual(notification === "updated" ? current : null);
      expect(listener).toHaveBeenLastCalledWith(notification === "updated" ? current : null, null);
      unsubscribe();
      cache.scope.dispose();
    },
  );

  it("unsubscribes one goal observer without interrupting another", () => {
    const cache = cacheWithRequestHandlers({});
    const goal = threadGoalFixture({ objective: "Current" });
    cache.threadGoalQueries.applyNotification({
      method: "thread/goal/updated",
      params: { threadId: "thread", turnId: null, goal: { ...goal, createdAt: 1, updatedAt: 1 } },
    });
    const firstPanel = vi.fn();
    const secondPanel = vi.fn();
    const unsubscribeFirst = cache.threadGoalQueries.observe("thread", firstPanel);
    const unsubscribeSecond = cache.threadGoalQueries.observe("thread", secondPanel);
    expect(firstPanel).toHaveBeenCalledWith(goal, null);
    expect(secondPanel).toHaveBeenCalledWith(goal, null);

    unsubscribeFirst();
    firstPanel.mockClear();
    secondPanel.mockClear();
    cache.threadGoalQueries.applyNotification({
      method: "thread/goal/cleared",
      params: { threadId: "thread" },
    });
    expect(firstPanel).not.toHaveBeenCalled();
    expect(secondPanel).toHaveBeenCalledExactlyOnceWith(null, null);
    unsubscribeSecond();
    cache.scope.dispose();
  });

  it("shares tool inventory requests and scopes MCP status by thread", async () => {
    const plugins = vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] });
    const mcpServers = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
    const cache = cacheWithRequestHandlers({
      "plugin/installed": plugins,
      "mcpServerStatus/list": mcpServers,
    });

    await Promise.all([cache.toolInventoryQueries.ensure("thread-a"), cache.toolInventoryQueries.ensure("thread-a")]);
    await cache.toolInventoryQueries.ensure("thread-b");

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
    const cache = cacheWithRequestHandlers({
      "plugin/installed": plugins,
      "mcpServerStatus/list": mcpServers,
    });
    await cache.toolInventoryQueries.ensure("thread");

    const refreshed = await cache.toolInventoryQueries.refresh("thread");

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
    const cache = cacheWithRequestHandlers({
      "plugin/installed": plugins,
      "mcpServerStatus/list": vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    });

    const cold = await cache.toolInventoryQueries.ensure("thread");
    expect(cold.plugins).toBeNull();
    expect(cold.pluginsError).toContain("/marketplace.json: permission denied");
    const loaded = await cache.toolInventoryQueries.refresh("thread");
    expect(loaded.plugins?.map((plugin) => plugin.name)).toEqual(["notes"]);
    expect(loaded.pluginsError).toBeNull();
    const failed = await cache.toolInventoryQueries.refresh("thread");
    expect(failed.plugins).toEqual(loaded.plugins);
    expect(failed.pluginsError).toContain("permission denied");
    const recovered = await cache.toolInventoryQueries.refresh("thread");
    expect(recovered.plugins).toEqual([]);
    expect(recovered.pluginsError).toBeNull();
    cache.scope.dispose();
  });

  it("revalidates only the observed thread-scoped MCP resource named by OAuth", async () => {
    const mcpServers = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
    const cache = cacheWithRequestHandlers({
      "plugin/installed": vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] }),
      "mcpServerStatus/list": mcpServers,
    });
    const unsubscribe = cache.toolInventoryQueries.observe("thread-a", () => undefined);
    await cache.toolInventoryQueries.ensure("thread-a");
    expect(mcpServers).toHaveBeenCalledOnce();
    cache.toolInventoryQueries.handleMcpOauthLoginCompleted("thread-b");
    await Promise.resolve();
    expect(mcpServers).toHaveBeenCalledOnce();

    cache.toolInventoryQueries.handleMcpOauthLoginCompleted("thread-a");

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
    const cache = cacheWithRequestHandlers({
      "plugin/installed": vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] }),
      "mcpServerStatus/list": mcpServers,
    });
    const ensuring = cache.toolInventoryQueries.ensure("thread");
    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledOnce());

    cache.toolInventoryQueries.handleMcpOauthLoginCompleted("thread");
    stale.resolve({ data: [mcpStatus("stale")], nextCursor: null });
    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledTimes(2));
    cache.toolInventoryQueries.handleMcpOauthLoginCompleted("thread");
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
    expect(cache.toolInventoryQueries.snapshot("thread")?.mcpServers?.map((server) => server.name)).toEqual(["final"]);
  });

  it("withholds cached registrations during revalidation and after a failed refresh", async () => {
    const oldPage = { data: [mcpStatus("old")], nextCursor: null };
    const nextPage = deferred<typeof oldPage>();
    const list = vi.fn().mockResolvedValueOnce(oldPage).mockReturnValueOnce(nextPage.promise).mockRejectedValueOnce(new Error("offline"));
    const { toolInventoryQueries } = cacheWithRequestHandlers({ "mcpServerStatus/list": list });
    const listener = vi.fn();
    const unsubscribe = toolInventoryQueries.observeMcpRegistrations("thread", listener);
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith([expect.objectContaining({ name: "old" })]));
    unsubscribe();
    listener.mockClear();
    const stop = toolInventoryQueries.observeMcpRegistrations("thread", listener);
    expect(listener.mock.calls.every(([value]) => value === null)).toBe(true);
    nextPage.resolve({ data: [mcpStatus("current")], nextCursor: null });
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith([expect.objectContaining({ name: "current" })]));
    await toolInventoryQueries.refresh("thread");
    expect(listener).toHaveBeenLastCalledWith(null);
    stop();
  });

  it("keeps MCP startup diagnostics in the thread-scoped query until a successful refresh", async () => {
    const initial = deferred<{ data: ReturnType<typeof mcpStatus>[]; nextCursor: null }>();
    const mcpServers = vi
      .fn()
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValue({ data: [mcpStatus("github", "connected")], nextCursor: null });
    const cache = cacheWithRequestHandlers({
      "plugin/installed": vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] }),
      "mcpServerStatus/list": mcpServers,
    });
    const failure = {
      environmentId: null,
      threadId: "thread-a",
      name: "github",
      status: "failed",
      error: "missing token",
      failureReason: "reauthenticationRequired",
    } as const;
    cache.toolInventoryQueries.handleMcpStartupStatusUpdated(failure);
    const ensuring = cache.toolInventoryQueries.ensure("thread-a");
    await vi.waitFor(() => expect(mcpServers).toHaveBeenCalledOnce());

    cache.toolInventoryQueries.handleMcpStartupStatusUpdated(failure);
    initial.resolve({ data: [mcpStatus("github", "connected")], nextCursor: null });
    await expect(ensuring).resolves.toMatchObject({
      mcpServers: [{ name: "github", connectionStatus: "connected" }],
      mcpDiagnostics: [{ name: "github", connectionStatus: "failed", message: "missing token" }],
    });
    expect(cache.toolInventoryQueries.snapshot("thread-b")).toMatchObject({ mcpServers: null, mcpDiagnostics: [] });

    cache.toolInventoryQueries.handleMcpStartupStatusUpdated({ ...failure, status: "ready", error: null, failureReason: null });
    expect(cache.toolInventoryQueries.snapshot("thread-a")?.mcpDiagnostics).toEqual([
      { name: "github", environmentId: null, connectionStatus: "connected", message: null, authenticationIssue: null },
    ]);
    await cache.toolInventoryQueries.refresh("thread-a");
    expect(cache.toolInventoryQueries.snapshot("thread-a")).toMatchObject({
      mcpServers: [{ name: "github", connectionStatus: "connected" }],
      mcpDiagnostics: [],
    });
  });

  it("refreshes only live MCP subscriptions after an app-list update", async () => {
    const plugins = vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] });
    const list = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
    const { toolInventoryQueries, scope } = cacheWithRequestHandlers({ "plugin/installed": plugins, "mcpServerStatus/list": list });
    const closed = vi.fn();
    const live = vi.fn();
    const closeInventory = toolInventoryQueries.observe("closed-panel", closed);
    const closeRegistrations = toolInventoryQueries.observeMcpRegistrations("closed-registrations", closed);
    toolInventoryQueries.observe("live", live);
    await Promise.all(["closed-panel", "closed-registrations", "live"].map((thread) => toolInventoryQueries.ensure(thread)));

    closeInventory();
    closeRegistrations();
    closed.mockClear();
    plugins.mockClear();
    list.mockClear().mockResolvedValue({ data: [mcpStatus("updated")], nextCursor: null });
    toolInventoryQueries.handleAppListUpdated();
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
    const cache = cacheWithRequestHandlers({
      "plugin/installed": vi.fn().mockResolvedValue({ marketplaces: [], marketplaceLoadErrors: [] }),
      "mcpServerStatus/list": vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    });
    const observeDiagnostics = (thread: string, listener: (ids: (string | null)[] | undefined) => void) =>
      cache.toolInventoryQueries.observe(thread, (value) => listener(value?.mcpDiagnostics.map((item) => item.environmentId)));
    const first = vi.fn();
    const second = vi.fn();
    observeDiagnostics("thread-a", first);
    observeDiagnostics("thread-b", second);
    await Promise.all([cache.toolInventoryQueries.ensure("thread-a"), cache.toolInventoryQueries.ensure("thread-b")]);
    cache.toolInventoryQueries.handleMcpStartupStatusUpdated({
      environmentId: null,
      threadId: null,
      name: "github",
      status: "starting",
      error: null,
      failureReason: null,
    });
    cache.toolInventoryQueries.handleMcpStartupStatusUpdated({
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
    expect(cache.toolInventoryQueries.snapshot("thread-future")?.mcpDiagnostics.map((item) => item.environmentId)).toEqual([null]);

    await cache.toolInventoryQueries.refresh("thread-a");
    expect(cache.toolInventoryQueries.snapshot("thread-a")?.mcpDiagnostics.map((item) => item.environmentId)).toEqual([null]);
    expect(cache.toolInventoryQueries.snapshot("thread-b")?.mcpDiagnostics.map((item) => item.environmentId)).toEqual([null]);

    await cache.toolInventoryQueries.refresh(null);
    expect(cache.toolInventoryQueries.snapshot("thread-a")?.mcpDiagnostics).toEqual([]);
    expect(cache.toolInventoryQueries.snapshot("thread-b")?.mcpDiagnostics).toEqual([]);
    cache.scope.dispose();
  });

  it("tears down observers without notifying them after disposal", async () => {
    const pending = deferred<readonly []>();
    const cache = createCache({
      withClient: vi.fn(() => pending.promise) as AppServerClientAccess["withClient"],
    });
    const listener = vi.fn();
    const cleanup = vi.fn();
    const unsubscribe = cache.scope.trackObserver(cleanup);
    cache.metadataQueries.observeMetadataResource("models", listener);

    const fetch = cache.metadataQueries.fetchModels();
    listener.mockClear();
    cache.scope.dispose();
    unsubscribe();
    expect(cleanup).toHaveBeenCalledOnce();
    pending.resolve([]);
    await fetch.catch(() => undefined);

    expect(listener).not.toHaveBeenCalled();
  });

  it("reuses a successful empty active thread query for reads and new observers", async () => {
    const fetchThreads = vi.fn<ThreadListReader>().mockResolvedValue([]);
    const { catalog } = threadCatalogFixture(fetchThreads);

    await catalog.fetchActiveThreads();
    const listener = vi.fn();
    const unsubscribe = catalog.observeActiveThreadsResult(listener);
    try {
      expect(listener).toHaveBeenCalledExactlyOnceWith({
        value: [],
        error: null,
        isFetching: false,
        hasMore: false,
        isFetchingNextPage: false,
      });
    } finally {
      unsubscribe();
    }
    await expect(catalog.fetchActiveThreads()).resolves.toEqual([]);

    expect(fetchThreads).toHaveBeenCalledOnce();
  });

  it("preserves the last-known-good active thread list when a refresh fails", async () => {
    const fetchThreads = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([{ ...threadListRecord({ id: "target" }), name: "cached" }])
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([threadListRecord({ id: "target", name: "refreshed" })]);
    const { catalog } = threadCatalogFixture(fetchThreads);
    await catalog.refreshActiveThreads();

    await expect(catalog.refreshActiveThreads()).rejects.toThrow("offline");
    catalog.facts.apply({ type: "thread-renamed", threadId: "target", name: "from-event" });
    expect(catalog.activeThreadsSnapshot()?.[0]?.name).toBe("from-event");
    await expect(catalog.fetchActiveThreads()).resolves.toMatchObject([{ ...thread("target"), name: "refreshed" }]);
  });

  it("shares concurrent active thread refreshes within one resource identity", async () => {
    const pending = deferred<readonly AppServerThread[]>();
    const fetchThreads = vi.fn(() => pending.promise);
    const { catalog } = threadCatalogFixture(fetchThreads);

    const first = catalog.refreshActiveThreads();
    const second = catalog.refreshActiveThreads();
    await nextEventLoopTurn();

    expect(fetchThreads).toHaveBeenCalledOnce();
    pending.resolve([threadListRecord({ id: "shared" })]);
    await Promise.all([first, second]);
    expect(catalog.activeThreadsSnapshot()).toMatchObject([thread("shared")]);
  });

  it("includes an unrelated next page even when the replacement is being created or archived", async () => {
    const source = thread("source");
    const child = thread("child");
    const older = thread("older");
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [source], nextCursor: "older" })
      .mockResolvedValueOnce({ data: [child, older], nextCursor: null });
    const { threadCatalog: catalog } = cacheWithRequestHandlers({ "thread/list": listThreads });
    await catalog.fetchActiveThreads();
    const pending = catalog.beginReplacement(source.id);
    const loadMore = catalog.loadMoreActiveThreads();
    await nextEventLoopTurn();
    expect(listThreads).toHaveBeenCalledWith(expect.objectContaining({ cursor: "older" }));
    expect(catalog.activeThreadsSnapshot()).toEqual([source]);

    pending.attach(child);
    await loadMore;
    expect(catalog.activeThreadsSnapshot()).toEqual([source, older]);
    expect(catalog.hasMoreActiveThreads()).toBe(false);
    pending.finish(false);
    expect(new Set(catalog.activeThreadsSnapshot())).toEqual(new Set([source, child, older]));
  });

  it.each(["thread-archived", "thread-deleted"] as const)("keeps %s authoritative over an earlier resume read", async (type) => {
    const { catalog } = threadCatalogFixture(async () => [threadListRecord({ id: "target" })]);
    await catalog.fetchActiveThreads();
    const finish = deferred<void>();
    const read = catalog.withResumePublication("target", async (publish) => {
      await finish.promise;
      return publish(thread("target"));
    });
    catalog.facts.apply({ type, threadId: "target" });
    finish.resolve();
    await expect(read).resolves.toBe(false);
    expect(catalog.activeThreadsSnapshot()?.map((row) => row.id)).not.toContain("target");
    await expect(catalog.withResumePublication("target", async (publish) => publish(thread("target")))).resolves.toBe(true);
  });

  it("orders resume publication against archive facts held for fork replacement", async () => {
    const { catalog } = threadCatalogFixture(async () => [threadListRecord({ id: "source" })]);
    await catalog.fetchActiveThreads();
    const replacement = catalog.beginReplacement("source", "retry");
    const release = deferred<void>();
    const resume = () =>
      catalog.withResumePublication("source", async (publish) => {
        await release.promise;
        return publish(thread("source"));
      });
    const beforeArchive = resume();
    catalog.facts.applyBatch([
      { type: "thread-archived", threadId: "source" },
      { type: "thread-unarchived", threadId: "source" },
    ]);
    const afterRestore = resume();
    replacement.finish(true);
    release.resolve();
    await expect(Promise.all([beforeArchive, afterRestore])).resolves.toEqual([false, true]);
  });

  it("keeps active and archived thread list snapshots separate", async () => {
    const fetchThreads = vi.fn((archived: boolean) => Promise.resolve([threadListRecord({ id: archived ? "archived" : "active" })]));
    const { catalog } = threadCatalogFixture(fetchThreads);

    await catalog.refreshActiveThreads();
    await expect(catalog.refreshArchivedThreads()).resolves.toMatchObject([thread("archived", true)]);

    expect(catalog.activeThreadsSnapshot()).toMatchObject([thread("active")]);
    expect(catalog.archivedThreadsSnapshot()).toMatchObject([thread("archived", true)]);

    const archivedResults = vi.fn();
    const stop = catalog.watchArchivedThreads(({ value }) => archivedResults(value));
    try {
      expect(archivedResults).toHaveBeenLastCalledWith([expect.objectContaining(thread("archived", true))]);
      catalog.facts.apply({ type: "thread-deleted", threadId: "archived" });
      expect(archivedResults).toHaveBeenLastCalledWith([]);
      expect(catalog.activeThreadsSnapshot()).toMatchObject([thread("active")]);
    } finally {
      stop();
    }
  });

  it("keeps the last observed value when another listener closes the observation during publication", async () => {
    const { catalog } = threadCatalogFixture(async () => [threadListRecord({ id: "archived" })]);
    await catalog.refreshArchivedThreads();
    const archived = vi.fn();
    let stopSecond: (() => void) | undefined;
    const stopFirst = catalog.watchArchivedThreads(({ value }) => {
      if (value?.length === 0) stopSecond?.();
    });
    stopSecond = catalog.watchArchivedThreads(archived);
    catalog.facts.apply({ type: "thread-deleted", threadId: "archived" });

    expect(archived).toHaveBeenCalledOnce();
    expect(archived.mock.lastCall?.[0].value).toMatchObject([thread("archived", true)]);
    stopFirst();
  });

  it("loads active thread history one page at a time", async () => {
    const { cache, listThreads } = paginatedCatalogFixture();

    await cache.threadCatalog.refreshActiveThreads();
    expect(cache.threadCatalog.hasMoreActiveThreads()).toBe(true);
    expect(listThreads).toHaveBeenCalledOnce();

    cache.threadCatalog.facts.apply({ type: "thread-renamed", threadId: "first", name: "renamed" });
    await cache.threadCatalog.loadMoreActiveThreads();
    expect(cache.threadCatalog.activeThreadsSnapshot()).toEqual([{ ...thread("first"), name: "renamed" }, thread("second")]);
    expect(cache.threadCatalog.hasMoreActiveThreads()).toBe(false);
    expect(cache.threadCatalog.recentActiveThreadsSnapshot()).toEqual([{ ...thread("first"), name: "renamed" }]);
    expect(listThreads).toHaveBeenNthCalledWith(2, {
      cwd: "/vault",
      cursor: "page-2",
      archived: false,
      sortKey: "recency_at",
      sortDirection: "desc",
    });
  });

  it("loads every pinned thread before paginating unpinned history", async () => {
    const listThreads = vi.fn((params: unknown) => {
      const request = params as { sectionId?: string; cursor?: string };
      if (request.sectionId === BUILT_IN_PINNED_THREAD_SECTION_ID) {
        return request.cursor === "pinned-page-2"
          ? Promise.resolve({
              data: [{ ...thread("older-pinned"), section: { id: BUILT_IN_PINNED_THREAD_SECTION_ID, name: "Pinned" } }],
              nextCursor: null,
            })
          : Promise.resolve({
              data: [{ ...thread("pinned"), section: { id: BUILT_IN_PINNED_THREAD_SECTION_ID, name: "Pinned" } }],
              nextCursor: "pinned-page-2",
            });
      }
      if (request.cursor === "page-2") return Promise.resolve({ data: [thread("older")], nextCursor: null });
      return Promise.resolve({
        data: [
          { ...thread("pinned"), section: { id: BUILT_IN_PINNED_THREAD_SECTION_ID, name: "Pinned" } },
          { ...thread("recent"), recencyAt: 10 },
        ],
        nextCursor: "page-2",
      });
    });
    const cache = cacheWithRequestHandlers({ "thread/list": listThreads }, cacheContext(), { exposePinnedFilters: true });

    await cache.threadCatalog.refreshActiveThreads();
    expect(cache.threadCatalog.activeThreadsSnapshot()).toMatchObject([
      { id: "pinned", isPinned: true },
      { id: "older-pinned", isPinned: true },
      { id: "recent" },
    ]);
    await cache.threadCatalog.loadMoreActiveThreads();
    expect(cache.threadCatalog.activeThreadsSnapshot()).toMatchObject([
      { id: "pinned", isPinned: true },
      { id: "older-pinned", isPinned: true },
      { id: "recent" },
      { id: "older" },
    ]);
    expect(cache.threadCatalog.recentActiveThreadsSnapshot()?.map((thread) => thread.id)).toEqual(["pinned", "older-pinned", "recent"]);
    expect(listThreads).toHaveBeenCalledWith(expect.objectContaining({ sectionId: BUILT_IN_PINNED_THREAD_SECTION_ID }));
    expect(listThreads).toHaveBeenCalledWith(
      expect.objectContaining({ sectionId: BUILT_IN_PINNED_THREAD_SECTION_ID, cursor: "pinned-page-2" }),
    );
    expect(listThreads).toHaveBeenCalledWith(expect.not.objectContaining({ sectionId: expect.anything() }));
    expect(listThreads).toHaveBeenCalledWith(expect.objectContaining({ cursor: "page-2" }));
  });

  it("moves an opened older thread to the front without discarding loaded history", async () => {
    const recent = { ...thread("recent"), recencyAt: 20 };
    const older = { ...thread("older"), recencyAt: 10 };
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [recent], nextCursor: "page-2" })
      .mockResolvedValueOnce({ data: [older], nextCursor: null });
    const cache = cacheWithRequestHandlers({ "thread/list": listThreads });
    await cache.threadCatalog.refreshActiveThreads();
    await cache.threadCatalog.loadMoreActiveThreads();

    cache.threadCatalog.facts.apply({ type: "thread-upserted", thread: { ...older, recencyAt: 30 } });

    expect(cache.threadCatalog.activeThreadsSnapshot()?.map((item) => item.id)).toEqual(["older", "recent"]);
    expect(cache.threadCatalog.recentActiveThreadsSnapshot()?.map((item) => item.id)).toEqual(["older"]);
    expect(listThreads).toHaveBeenCalledTimes(2);
  });

  it("keeps the recent window stable across event projections", async () => {
    const { cache } = paginatedCatalogFixture();
    await cache.threadCatalog.refreshActiveThreads();
    await cache.threadCatalog.loadMoreActiveThreads();

    cache.threadCatalog.facts.apply({ type: "thread-upserted", thread: { ...thread("new"), recencyAt: 30 } });
    expect(cache.threadCatalog.recentActiveThreadsSnapshot()?.map((item) => item.id)).toEqual(["new"]);

    cache.threadCatalog.facts.applyBatch([
      { type: "thread-deleted", threadId: "new" },
      { type: "thread-deleted", threadId: "first" },
    ]);
    expect(cache.threadCatalog.recentActiveThreadsSnapshot()?.map((item) => item.id)).toEqual(["second"]);
  });

  it("shares concurrent Load more requests through the InfiniteQuery", async () => {
    const nextPage = deferred<{ data: ReturnType<typeof thread>[]; nextCursor: null }>();
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [thread("first")], nextCursor: "page-2" })
      .mockImplementationOnce(() => nextPage.promise);
    const cache = cacheWithRequestHandlers({ "thread/list": listThreads });
    await cache.threadCatalog.refreshActiveThreads();

    const first = cache.threadCatalog.loadMoreActiveThreads();
    const second = cache.threadCatalog.loadMoreActiveThreads();
    await nextEventLoopTurn();

    expect(listThreads).toHaveBeenCalledTimes(2);
    nextPage.resolve({ data: [thread("second")], nextCursor: null });
    await Promise.all([first, second]);
    expect(cache.threadCatalog.activeThreadsSnapshot()).toEqual([thread("first"), thread("second")]);
  });

  it("does not append a stale load-more page after a newer first-page refresh", async () => {
    const oldPage = deferred<{ data: ReturnType<typeof thread>[]; nextCursor: string | null }>();
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [thread("old-first")], nextCursor: "old-page-2" })
      .mockImplementationOnce(() => oldPage.promise)
      .mockResolvedValueOnce({ data: [thread("new-first")], nextCursor: "new-page-2" });
    const cache = cacheWithRequestHandlers({ "thread/list": listThreads });
    await cache.threadCatalog.refreshActiveThreads();

    const loadMore = cache.threadCatalog.loadMoreActiveThreads();
    await nextEventLoopTurn();
    await cache.threadCatalog.refreshActiveThreads();
    oldPage.resolve({ data: [thread("old-second")], nextCursor: null });

    await loadMore;
    expect(cache.threadCatalog.activeThreadsSnapshot()).toEqual([thread("new-first")]);
    expect(cache.threadCatalog.hasMoreActiveThreads()).toBe(true);
  });

  it.each(["fork replacement", "deletion"])("finishes a requested page from the current cursor after a %s", async (action) => {
    const source = thread("source");
    const child = thread("child");
    const older = thread("older");
    const stale = deferred<{ data: Thread[]; nextCursor: null }>();
    const currentPage = deferred<{ data: Thread[]; nextCursor: null }>();
    let firstPage = { data: [source], nextCursor: "before" };
    const { threadCatalog: catalog } = cacheWithRequestHandlers({
      "thread/list": async (params) => {
        const { cursor, archived } = params as { cursor?: string; archived?: boolean };
        if (archived) return { data: [], nextCursor: null };
        if (cursor === "before") return stale.promise;
        return cursor === "after" ? currentPage.promise : firstPage;
      },
    });
    await catalog.fetchActiveThreads();
    const replacement = action === "fork replacement" ? catalog.beginReplacement(source.id) : null;
    replacement?.attach(child);
    const loadMore = catalog.loadMoreActiveThreads();
    await nextEventLoopTurn();
    firstPage = { data: [child], nextCursor: "after" };
    if (replacement) replacement.finish(true);
    else catalog.facts.apply({ type: "thread-deleted", threadId: source.id });
    stale.resolve({ data: [source], nextCursor: null });
    await nextEventLoopTurn();
    catalog.facts.apply({ type: replacement ? "thread-archived" : "thread-deleted", threadId: source.id });
    currentPage.resolve({ data: [older], nextCursor: null });
    await loadMore;

    expect(catalog.activeThreadsSnapshot()).toEqual([child, older]);
    expect(catalog.hasMoreActiveThreads()).toBe(false);
  });

  it("projects an exact event without preserving a synthetic page boundary", async () => {
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [thread("old-first"), thread("old-second")], nextCursor: "page-2" })
      .mockResolvedValueOnce({ data: [thread("new-first"), thread("old-first")], nextCursor: "page-2" });
    const cache = cacheWithRequestHandlers({ "thread/list": listThreads });
    await cache.threadCatalog.refreshActiveThreads();

    cache.threadCatalog.facts.apply({ type: "thread-upserted", thread: thread("new-first") });
    expect(cache.threadCatalog.activeThreadsSnapshot()?.map((item) => item.id)).toEqual(["new-first", "old-first", "old-second"]);
    expect(listThreads).toHaveBeenCalledOnce();

    await cache.threadCatalog.refreshActiveThreads();

    expect(cache.threadCatalog.activeThreadsSnapshot()?.map((item) => item.id)).toEqual(["new-first", "old-first"]);
    expect(cache.threadCatalog.hasMoreActiveThreads()).toBe(true);
  });

  it("refreshes a structurally invalidated cursor chain before loading more", async () => {
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [thread("old-first")], nextCursor: "old-page-2" })
      .mockResolvedValueOnce({ data: [thread("event-thread")], nextCursor: "new-page-2" })
      .mockResolvedValueOnce({ data: [thread("new-second")], nextCursor: null });
    const cache = cacheWithRequestHandlers({ "thread/list": listThreads });
    await cache.threadCatalog.refreshActiveThreads();
    cache.threadCatalog.facts.apply({ type: "thread-upserted", thread: thread("event-thread") });

    await cache.threadCatalog.loadMoreActiveThreads();
    expect(cache.threadCatalog.activeThreadsSnapshot()).toEqual([thread("event-thread"), thread("new-second")]);
    expect(listThreads).toHaveBeenNthCalledWith(3, {
      cwd: "/vault",
      cursor: "new-page-2",
      archived: false,
      sortKey: "recency_at",
      sortDirection: "desc",
    });
  });

  it("updates a loaded thread in place instead of inventing a new rank", async () => {
    const { cache, listThreads } = paginatedCatalogFixture();
    await cache.threadCatalog.refreshActiveThreads();
    await cache.threadCatalog.loadMoreActiveThreads();

    cache.threadCatalog.facts.apply({ type: "thread-upserted", thread: { ...thread("second"), name: "Updated without re-ranking" } });

    expect(cache.threadCatalog.activeThreadsSnapshot()).toEqual([
      thread("first"),
      { ...thread("second"), name: "Updated without re-ranking" },
    ]);
    expect(listThreads).toHaveBeenCalledTimes(2);
  });

  it("preserves an in-flight refresh after applying an exact event", async () => {
    const staleRead = deferred<{ data: ReturnType<typeof thread>[]; nextCursor: null }>();
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ ...thread("target"), name: "initial" }], nextCursor: null })
      .mockImplementationOnce(() => staleRead.promise)
      .mockResolvedValueOnce({ data: [{ ...thread("target"), name: "authoritative" }], nextCursor: null });
    const cache = cacheWithRequestHandlers({ "thread/list": listThreads });
    await cache.threadCatalog.refreshActiveThreads();

    const refresh = cache.threadCatalog.refreshActiveThreads();
    await nextEventLoopTurn();
    cache.threadCatalog.facts.apply({ type: "thread-renamed", threadId: "target", name: "from-event" });

    expect(cache.threadCatalog.activeThreadsSnapshot()?.[0]?.name).toBe("from-event");
    staleRead.resolve({ data: [{ ...thread("target"), name: "stale" }], nextCursor: null });
    await refresh;
    await vi.waitFor(() => expect(cache.threadCatalog.activeThreadsSnapshot()?.[0]?.name).toBe("authoritative"));
    expect(listThreads).toHaveBeenCalledTimes(3);
  });

  it("returns the refreshed rows to an initial reader interrupted by an exact event", async () => {
    const staleRead = deferred<{ data: ReturnType<typeof thread>[]; nextCursor: null }>();
    const currentRead = deferred<{ data: Thread[]; nextCursor: null }>();
    const listThreads = vi.fn().mockReturnValueOnce(staleRead.promise).mockReturnValueOnce(currentRead.promise);
    const cache = cacheWithRequestHandlers({ "thread/list": listThreads });

    const initial = cache.threadCatalog.fetchActiveThreads();
    await nextEventLoopTurn();
    cache.threadCatalog.facts.apply({ type: "thread-renamed", threadId: "target", name: "from-event" });
    staleRead.resolve({ data: [{ ...thread("target"), name: "stale" }], nextCursor: null });

    await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(2));
    const current = [{ ...thread("target"), name: "authoritative" }];
    currentRead.resolve({ data: current, nextCursor: null });
    await expect(initial).resolves.toEqual(current);
    expect(cache.threadCatalog.activeThreadsSnapshot()).toEqual(current);
  });

  it("refetches after an exact lifecycle fact arrives following an initial thread read failure", async () => {
    const listThreads = vi
      .fn()
      .mockRejectedValueOnce(new Error("threads offline"))
      .mockResolvedValueOnce({ data: [thread("created")], nextCursor: null });
    const cache = cacheWithRequestHandlers({ "thread/list": listThreads });

    await expect(cache.threadCatalog.refreshActiveThreads()).rejects.toThrow("threads offline");
    cache.threadCatalog.facts.apply({ type: "thread-upserted", thread: thread("created") });

    await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(cache.threadCatalog.activeThreadsSnapshot()).toEqual([thread("created")]));
  });

  it("shares an open picker's full scan without paging the recent list", async () => {
    const listThreads = vi.fn(async (params: unknown) =>
      (params as { cursor?: string }).cursor
        ? { data: [thread("older")], nextCursor: null }
        : { data: [thread("recent")], nextCursor: "older" },
    );
    const { threadCatalog: catalog } = cacheWithRequestHandlers({ "thread/list": listThreads });
    await catalog.fetchActiveThreads();
    const published = vi.fn();
    const search = catalog.watchActiveThreadSearch(published);
    expect(listThreads).toHaveBeenCalledOnce();

    await Promise.all([catalog.fetchActiveThreadSearch(), catalog.fetchActiveThreadSearch()]);
    await catalog.fetchActiveThreadSearch();
    expect(published.mock.lastCall?.[0].value).toEqual([thread("recent"), thread("older")]);
    expect(listThreads).toHaveBeenCalledTimes(3);
    expect(catalog.recentActiveThreadsSnapshot()).toEqual([thread("recent")]);
    expect(catalog.hasMoreActiveThreads()).toBe(true);
    search();
  });

  it("publishes a search-only source's archive even when the reopened picker receives a stale reply", async () => {
    const source = thread("source");
    const child = thread("child");
    const stale = deferred<readonly AppServerThread[]>();
    const fetchThreads = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([threadListRecord({ id: source.id })])
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValue([threadListRecord({ id: child.id })]);
    const { catalog } = threadCatalogFixture((archived) => (archived ? Promise.resolve([]) : fetchThreads(false)));
    await catalog.refreshArchivedThreads();
    const originalSearch = catalog.watchActiveThreadSearch(vi.fn());
    await catalog.fetchActiveThreadSearch();
    const publication = catalog.beginReplacement(source.id);
    originalSearch();

    publication.attach(child);
    const published = vi.fn();
    const reopened = catalog.watchActiveThreadSearch(published);
    const reading = catalog.fetchActiveThreadSearch().catch(() => undefined);
    await nextEventLoopTurn();
    expect(published.mock.lastCall?.[0].isFetching).toBe(true);
    publication.finish(true);
    expect(catalog.archivedThreadsSnapshot()).toMatchObject([{ ...source, archived: true }]);
    stale.resolve([threadListRecord({ id: source.id })]);
    await reading;
    await vi.waitFor(() => expect(published.mock.lastCall?.[0].value).toMatchObject([child]));
    reopened();
  });

  it("retries an interrupted search after reconnecting the same picker", async () => {
    const fetchThreads = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([threadListRecord({ id: "child" })])
      .mockResolvedValue([threadListRecord({ id: "fresh" })]);
    const { catalog, scope } = threadCatalogFixture(fetchThreads);
    const fork = catalog.beginReplacement("source");
    const published = vi.fn();
    const search = catalog.watchActiveThreadSearch(published);
    const interrupted = catalog.fetchActiveThreadSearch();
    await nextEventLoopTurn();
    expect(published.mock.lastCall?.[0].isFetching).toBe(true);

    scope.invalidate();
    await expect(interrupted).rejects.toThrow();
    fork.finish(false);
    await catalog.fetchActiveThreadSearch();
    expect(published.mock.lastCall?.[0].value).toMatchObject([thread("fresh")]);
    search();
  });

  it("runs local app-server queries independently of browser network state", async () => {
    const listModels = vi.fn().mockResolvedValue({ data: [catalogModel("local")] });
    const cache = cacheWithRequestHandlers({ "model/list": listModels });
    onlineManager.setOnline(false);

    try {
      await expect(cache.metadataQueries.fetchModels()).resolves.toMatchObject([{ model: "local" }]);
      expect(listModels).toHaveBeenCalledOnce();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it.each([false, true])("publishes cached model snapshots immediately (fetching: %s)", async (fetching) => {
    const pending = deferred<{ data: CatalogModel[] }>();
    const listModels = vi
      .fn()
      .mockResolvedValueOnce({ data: [catalogModel("cached")] })
      .mockImplementationOnce(() => pending.promise);
    const cache = cacheWithRequestHandlers({ "model/list": listModels });
    const cached = await cache.metadataQueries.fetchModels();
    const refresh = fetching ? cache.metadataQueries.refreshModels() : null;
    if (fetching) await nextEventLoopTurn();
    const metadataListener = vi.fn();
    const modelsListener = vi.fn();
    const unsubscribeMetadata = cache.metadataQueries.observeMetadataResource("models", metadataListener);
    const models = cache.metadataQueries.watchModels(modelsListener);

    try {
      expect(metadataListener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "models", value: cached }));
      expect(modelsListener).toHaveBeenLastCalledWith({ value: cached, error: null, isFetching: fetching });
    } finally {
      unsubscribeMetadata();
      models();
      pending.resolve({ data: [catalogModel("refreshed")] });
      await refresh;
      cache.scope.dispose();
    }
  });

  it("clears snapshots and rejects new reads after disposal", async () => {
    const listModels = vi.fn().mockResolvedValue({ data: [catalogModel("cached")] });
    const cache = cacheWithRequestHandlers({ "model/list": listModels });
    await cache.metadataQueries.fetchModels();

    cache.scope.dispose();

    expect(cache.metadataQueries.metadataSnapshot("models")).toBeNull();
    await expect(cache.metadataQueries.fetchModels()).rejects.toThrow("Codex execution runtime is no longer active.");
    expect(listModels).toHaveBeenCalledOnce();
  });

  it("fetches app-server metadata and models through their respective query records", async () => {
    const model: CatalogModel = {
      ...catalogModel("gpt-meta"),
      supportedReasoningEfforts: [{ reasoningEffort: "high", description: "Thorough reasoning" }],
      serviceTiers: [{ id: "fast", name: "Fast", description: "" }],
    };
    const cache = cacheWithRequestHandlers({
      "config/read": vi.fn().mockResolvedValue({}),
      "model/list": vi.fn().mockResolvedValue({ data: [model] }),
      "skills/list": vi.fn().mockResolvedValue({ data: [{ skills: [catalogSkill("writer")] }] }),
      "permissionProfile/list": vi.fn().mockResolvedValue({ data: [permissionProfile(":workspace")], nextCursor: null }),
      "account/rateLimits/read": vi.fn().mockResolvedValue({ rateLimits: appServerRateLimit(64), rateLimitsByLimitId: null }),
    });

    await cache.metadataQueries.refreshAppServerMetadata();
    expect(cache.metadataQueries.metadataSnapshot("skills")?.map((skill) => skill.name)).toEqual(["writer"]);
    expect(cache.metadataQueries.metadataSnapshot("permissionProfiles")?.map((profile) => profile.id)).toEqual([":workspace"]);
    expect(cache.metadataQueries.metadataSnapshot("rateLimits")?.primary?.usedPercent).toBe(64);
    expect(cache.metadataQueries.metadataDiagnosticsSnapshot().probes).toMatchObject({
      models: { status: "ok", checkedAt: expect.any(Number) },
      skills: { status: "ok", summary: "1 skills", checkedAt: expect.any(Number) },
      permissionProfiles: { status: "ok", summary: "1 profiles", checkedAt: expect.any(Number) },
      rateLimits: { status: "ok", summary: "available", checkedAt: expect.any(Number) },
    });
    expect(cache.metadataQueries.metadataSnapshot("models")).toMatchObject([
      {
        model: "gpt-meta",
        supportedReasoningEfforts: [{ reasoningEffort: "high", description: "Thorough reasoning" }],
        inputModalities: ["text"],
        serviceTiers: [{ id: "fast", name: "Fast" }],
      },
    ]);
  });

  it("publishes the authoritative hook catalog after a mutation", async () => {
    const hooksList = vi.fn().mockResolvedValue({
      data: [{ cwd: "/vault", hooks: [catalogHook({ trustStatus: "trusted" })], warnings: [], errors: [] }],
    });
    const write = vi.fn().mockResolvedValue({});
    const cache = cacheWithRequestHandlers({ "config/batchWrite": write, "hooks/list": hooksList });
    const listener = vi.fn();
    const stop = cache.metadataQueries.watchHooks(listener);

    const [untrustedHook] = hookItemsFromCatalogHooks([catalogHook({ trustStatus: "untrusted" })]);
    if (!untrustedHook) throw new Error("Expected hook fixture.");
    await cache.metadataQueries.trustHook(untrustedHook);

    expect(write).toHaveBeenCalledOnce();
    expect(hooksList).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenLastCalledWith({
      value: { hooks: [expect.objectContaining({ key: "hook-key", trustStatus: "trusted" })], warnings: [], errors: [] },
      error: null,
      isFetching: false,
    });
    stop();
  });

  it("keeps a successful hook write successful when catalog refresh fails", async () => {
    const failure = new Error("catalog unavailable");
    const hooksList = vi
      .fn()
      .mockResolvedValueOnce({
        data: [{ cwd: "/vault", hooks: [catalogHook({ trustStatus: "untrusted" })], warnings: [], errors: [] }],
      })
      .mockRejectedValue(failure);
    const write = vi.fn().mockResolvedValue({});
    const cache = cacheWithRequestHandlers({ "config/batchWrite": write, "hooks/list": hooksList });
    await cache.metadataQueries.refreshHooks();
    const listener = vi.fn();
    const stop = cache.metadataQueries.watchHooks(listener);
    const [untrustedHook] = hookItemsFromCatalogHooks([catalogHook({ trustStatus: "untrusted" })]);
    if (!untrustedHook) throw new Error("Expected hook fixture.");

    await expect(cache.metadataQueries.trustHook(untrustedHook)).resolves.toBeUndefined();

    expect(write).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenLastCalledWith({
      value: { hooks: [expect.objectContaining({ trustStatus: "untrusted" })], warnings: [], errors: [] },
      error: failure,
      isFetching: false,
    });
    stop();
  });

  it("publishes each metadata resource without waiting for unrelated refreshes", async () => {
    const skills = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const cache = cacheWithRequestHandlers(metadataRequestHandlers({ "skills/list": vi.fn(() => skills.promise) }));
    const runtimeConfigListener = vi.fn();
    const modelsListener = vi.fn();
    const skillsListener = vi.fn();
    const unsubscribers = [
      cache.metadataQueries.observeMetadataResource("runtimeConfig", runtimeConfigListener),
      cache.metadataQueries.observeMetadataResource("models", modelsListener),
      cache.metadataQueries.observeMetadataResource("skills", skillsListener),
    ];
    runtimeConfigListener.mockClear();
    modelsListener.mockClear();
    skillsListener.mockClear();

    const refresh = cache.metadataQueries.refreshAppServerMetadata();
    await vi.waitFor(() => {
      expect(runtimeConfigListener).toHaveBeenCalledWith(expect.objectContaining({ id: "runtimeConfig", value: expect.any(Object) }));
      expect(modelsListener).toHaveBeenCalledWith(expect.objectContaining({ id: "models", value: [] }));
    });
    expect(skillsListener).not.toHaveBeenCalled();

    skills.resolve({ data: [{ skills: [catalogSkill("writer")] }] });
    await refresh;

    expect(skillsListener).toHaveBeenCalledWith(
      expect.objectContaining({ id: "skills", value: [expect.objectContaining({ name: "writer" })] }),
    );
    for (const unsubscribe of unsubscribers) unsubscribe();
  });

  it("publishes completed skill refreshes, retains the last catalog on failure and recovers on the next notification", async () => {
    const retry = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const listSkills = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline at startup"))
      .mockReturnValueOnce(retry.promise)
      .mockRejectedValueOnce(new Error("refresh failed"))
      .mockResolvedValueOnce({ data: [{ skills: [catalogSkill("editor")] }] });
    const cache = cacheWithRequestHandlers(metadataRequestHandlers({ "skills/list": listSkills }));
    await cache.metadataQueries.ensureAppServerMetadata();

    const listener = vi.fn();
    const unsubscribe = cache.metadataQueries.observeMetadataResource("skills", listener);
    try {
      listener.mockClear();
      cache.metadataQueries.handleSkillsChanged();
      await nextEventLoopTurn();
      expect(listener).not.toHaveBeenCalled();
      retry.resolve({ data: [{ skills: [catalogSkill("writer")] }] });

      const expectPublication = async (name: string, status: string) => {
        await vi.waitFor(() =>
          expect(listener).toHaveBeenCalledExactlyOnceWith({
            id: "skills",
            value: [expect.objectContaining({ name })],
            probe: expect.objectContaining({ status }),
          }),
        );
        listener.mockClear();
      };
      await expectPublication("writer", "ok");
      cache.metadataQueries.handleSkillsChanged();
      await expectPublication("writer", "failed");
      cache.metadataQueries.handleSkillsChanged();
      await expectPublication("editor", "ok");
    } finally {
      unsubscribe();
    }
  });

  it("deduplicates metadata resource RPCs across concurrent full refreshes and model reads", async () => {
    const config = deferred<Record<string, never>>();
    const models = deferred<{ data: CatalogModel[] }>();
    const skills = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const profiles = deferred<{ data: RuntimePermissionProfileSummary[]; nextCursor: null }>();
    const limits = deferred<{ rateLimits: ReturnType<typeof appServerRateLimit>; rateLimitsByLimitId: null }>();
    const handlers = {
      "config/read": vi.fn(() => config.promise),
      "model/list": vi.fn(() => models.promise),
      "skills/list": vi.fn(() => skills.promise),
      "permissionProfile/list": vi.fn(() => profiles.promise),
      "account/rateLimits/read": vi.fn(() => limits.promise),
    };
    const cache = cacheWithRequestHandlers(handlers);

    const first = cache.metadataQueries.refreshAppServerMetadata();
    const second = cache.metadataQueries.refreshAppServerMetadata();
    await nextEventLoopTurn();
    const modelsRead = cache.metadataQueries.fetchModels();
    await nextEventLoopTurn();

    for (const handler of Object.values(handlers)) expect(handler).toHaveBeenCalledOnce();
    config.resolve({});
    models.resolve({ data: [catalogModel("gpt-shared")] });
    skills.resolve({ data: [{ skills: [] }] });
    profiles.resolve({ data: [], nextCursor: null });
    limits.resolve({ rateLimits: appServerRateLimit(0), rateLimitsByLimitId: null });
    await Promise.all([first, second]);
    await expect(modelsRead).resolves.toMatchObject([{ model: "gpt-shared" }]);
    expect(handlers["model/list"]).toHaveBeenCalledOnce();
    expect(cache.metadataQueries.metadataSnapshot("models")?.map((model) => model.model)).toEqual(["gpt-shared"]);
  });

  it("revalidates an in-flight skills read after a context notification", async () => {
    const stale = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const fresh = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const listSkills = vi
      .fn()
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => fresh.promise);
    const cache = cacheWithRequestHandlers(metadataRequestHandlers({ "skills/list": listSkills }));

    const fullRefresh = cache.metadataQueries.ensureAppServerMetadata();
    await nextEventLoopTurn();
    cache.metadataQueries.handleSkillsChanged();
    await vi.waitFor(() => expect(listSkills).toHaveBeenCalledTimes(2));
    expect(listSkills).toHaveBeenNthCalledWith(2, { cwds: ["/vault"], forceReload: false });

    stale.resolve({ data: [{ skills: [catalogSkill("old")] }] });
    fresh.resolve({ data: [{ skills: [catalogSkill("new")] }] });
    await fullRefresh;
    await vi.waitFor(() => expect(cache.metadataQueries.metadataSnapshot("skills")?.map((skill) => skill.name)).toEqual(["new"]));
  });

  it("loads explicit reviewer requirements without making their failure a config failure", async () => {
    const requirements = vi
      .fn()
      .mockResolvedValueOnce({ requirements: { allowedApprovalsReviewers: ["user"] } })
      .mockRejectedValueOnce(new Error("requirements unavailable"));
    const cache = cacheWithRequestHandlers(metadataRequestHandlers({ "configRequirements/read": requirements }));
    await cache.metadataQueries.refreshAppServerMetadata();
    expect(cache.metadataQueries.metadataSnapshot("runtimeConfig")?.allowedApprovalsReviewers).toEqual(["user"]);
    await cache.metadataQueries.refreshAppServerMetadata();
    expect(cache.metadataQueries.metadataSnapshot("runtimeConfig")).not.toBeNull();
    expect(cache.metadataQueries.metadataSnapshot("runtimeConfig")?.allowedApprovalsReviewers).toBeUndefined();
  });

  it("rejects an initial metadata refresh when runtime config fails after optional resources settle", async () => {
    const skills = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const cache = cacheWithRequestHandlers(
      metadataRequestHandlers({
        "config/read": vi.fn().mockRejectedValue(new Error("config offline")),
        "skills/list": vi.fn(() => skills.promise),
      }),
    );
    let settled = false;
    const refresh = cache.metadataQueries.refreshAppServerMetadata().finally(() => {
      settled = true;
    });
    await nextEventLoopTurn();
    expect(settled).toBe(false);

    skills.resolve({ data: [{ skills: [] }] });
    await expect(refresh).rejects.toThrow("config offline");
    expect(cache.metadataQueries.metadataSnapshot("runtimeConfig")).toBeNull();
  });

  it("rejects runtime config refresh failures while preserving prior config and refreshed optional resources", async () => {
    const readConfig = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("config offline"));
    const listSkills = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ skills: [catalogSkill("old")] }] })
      .mockResolvedValueOnce({ data: [{ skills: [catalogSkill("new")] }] });
    const cache = cacheWithRequestHandlers(metadataRequestHandlers({ "config/read": readConfig, "skills/list": listSkills }));
    await cache.metadataQueries.refreshAppServerMetadata();

    await expect(cache.metadataQueries.refreshAppServerMetadata()).rejects.toThrow("config offline");

    expect(cache.metadataQueries.metadataSnapshot("runtimeConfig")).not.toBeNull();
    expect(cache.metadataQueries.metadataSnapshot("skills")?.map((skill) => skill.name)).toEqual(["new"]);
  });

  it("keeps every last-known-good resource through the full metadata refresh path", async () => {
    const listModels = vi
      .fn()
      .mockResolvedValueOnce({ data: [catalogModel("gpt-cached")] })
      .mockRejectedValueOnce(new Error("models offline"));
    const listSkills = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ skills: [catalogSkill("cached-skill")] }] })
      .mockRejectedValueOnce(new Error("skills offline"));
    const listProfiles = vi
      .fn()
      .mockResolvedValueOnce({ data: [permissionProfile(":cached")], nextCursor: null })
      .mockRejectedValueOnce(new Error("profiles offline"));
    const readRateLimits = vi
      .fn()
      .mockResolvedValueOnce({ rateLimits: appServerRateLimit(17), rateLimitsByLimitId: null })
      .mockRejectedValueOnce(new Error("limits offline"));
    const cache = cacheWithRequestHandlers({
      "config/read": vi.fn().mockResolvedValue({}),
      "model/list": listModels,
      "skills/list": listSkills,
      "permissionProfile/list": listProfiles,
      "account/rateLimits/read": readRateLimits,
    });
    await cache.metadataQueries.refreshAppServerMetadata();

    await cache.metadataQueries.refreshAppServerMetadata();
    expect(cache.metadataQueries.metadataSnapshot("models")?.map((model) => model.model)).toEqual(["gpt-cached"]);
    expect(cache.metadataQueries.metadataSnapshot("skills")?.map((skill) => skill.name)).toEqual(["cached-skill"]);
    expect(cache.metadataQueries.metadataSnapshot("permissionProfiles")?.map((profile) => profile.id)).toEqual([":cached"]);
    expect(cache.metadataQueries.metadataSnapshot("rateLimits")?.primary?.usedPercent).toBe(17);
    expect(cache.metadataQueries.metadataDiagnosticsSnapshot().probes).toMatchObject({
      models: { status: "failed" },
      skills: { status: "failed", checkedAt: expect.any(Number) },
      permissionProfiles: { status: "failed", checkedAt: expect.any(Number) },
      rateLimits: { status: "failed", checkedAt: expect.any(Number) },
    });
  });
});

function cacheContext(overrides: Partial<AppServerExecutionContext> = {}): AppServerExecutionContext {
  return {
    codexPath: "codex",
    vaultPath: "/vault",
    ...overrides,
  };
}

function cacheWithRequestHandlers(
  handlers: Record<string, (params: unknown) => Promise<unknown>>,
  context: AppServerExecutionContext = cacheContext(),
  options: { exposePinnedFilters?: boolean } = {},
): TestQueryResources {
  const requestClient = {
    request: async (method: string, params: unknown) => {
      const handler = handlers[method];
      if (!handler) throw new Error(`Unexpected app-server request: ${method}`);
      if (method === "thread/list" && !options.exposePinnedFilters && params && typeof params === "object") {
        const threadListParams = params as Record<string, unknown>;
        if (threadListParams["sectionId"] === BUILT_IN_PINNED_THREAD_SECTION_ID) return { data: [], nextCursor: null };
      }
      return handler(params);
    },
  };
  return createCache(
    {
      withClient: async (operation) => operation(requestClient as never),
    },
    context,
  );
}

interface TestQueryResources {
  readonly scope: AppServerQueryScope;
  readonly metadataQueries: AppServerMetadataQueries;
  readonly threadCatalog: ThreadCatalog;
  readonly toolInventoryQueries: AppServerToolInventoryQueries;
  readonly threadGoalQueries: AppServerThreadGoalQueries;
}

function createCache(clientAccess: AppServerClientAccess, context: AppServerExecutionContext = cacheContext()): TestQueryResources {
  const scope = new AppServerQueryScope(context, clientAccess);
  return {
    scope,
    metadataQueries: new AppServerMetadataQueries(scope),
    threadCatalog: new ThreadCatalog(scope),
    toolInventoryQueries: new AppServerToolInventoryQueries(scope),
    threadGoalQueries: new AppServerThreadGoalQueries(scope),
  };
}

function permissionProfile(id: string): RuntimePermissionProfileSummary {
  return { id, description: null, allowed: true };
}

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

function catalogModel(model: string): CatalogModel {
  return {
    id: model,
    model,
    displayName: model,
    description: "",
    hidden: false,
    supportedReasoningEfforts: [],
    defaultReasoningEffort: "medium",
    inputModalities: ["text"],
    serviceTiers: [],
    defaultServiceTier: null,
    isDefault: false,
  };
}

function catalogSkill(name: string): CatalogSkillMetadata {
  return {
    name,
    description: "",
    path: `/tmp/${name}`,
    scope: "repo",
    pluginId: null,
    enabled: true,
  };
}

function catalogHook(
  overrides: Partial<Extract<CatalogHookMetadata, { handlerType: "command" }>> = {},
): Extract<CatalogHookMetadata, { handlerType: "command" }> {
  return {
    key: "hook-key",
    eventName: "postToolUse",
    handlerType: "command",
    matcher: "apply_patch",
    command: "node hook.js",
    statusMessage: null,
    sourcePath: "/vault/.codex/hooks.json",
    enabled: true,
    isManaged: false,
    currentHash: "hash",
    trustStatus: "trusted",
    ...overrides,
  };
}

function appServerRateLimit(usedPercent: number): RateLimitSnapshot {
  return {
    limitId: "codex",
    limitName: "Codex",
    primary: { usedPercent, windowDurationMins: 300, resetsAt: null },
    secondary: null,
    individualLimit: null,
    rateLimitReachedType: null,
  };
}

function thread(id: string, archived = false): Thread {
  return panelThreadFixture({ id, archived });
}

function paginatedCatalogFixture() {
  const listThreads = vi
    .fn()
    .mockResolvedValueOnce({ data: [thread("first")], nextCursor: "page-2" })
    .mockResolvedValueOnce({ data: [thread("second")], nextCursor: null });
  return { cache: cacheWithRequestHandlers({ "thread/list": listThreads }), listThreads };
}

function metadataRequestHandlers(overrides: Record<string, (params: unknown) => Promise<unknown>>) {
  return {
    "config/read": vi.fn().mockResolvedValue({}),
    "configRequirements/read": vi.fn().mockResolvedValue({ requirements: null }),
    "model/list": vi.fn().mockResolvedValue({ data: [] }),
    "skills/list": vi.fn().mockResolvedValue({ data: [{ skills: [] }] }),
    "permissionProfile/list": vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    "account/rateLimits/read": vi.fn().mockResolvedValue({ rateLimits: appServerRateLimit(0), rateLimitsByLimitId: null }),
    ...overrides,
  };
}
