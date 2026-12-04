// @vitest-environment jsdom

import { setImmediate as nextTask } from "node:timers/promises";
import { Modal } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import manifest from "../manifest.json";
import compatibility from "../src/app-server/compatibility.json";
import { BUILT_IN_PINNED_THREAD_SECTION_ID } from "../src/app-server/protocol/thread";
import type { PanelThreadActivity } from "../src/domain/threads/activity";
import { CodexExecutionRuntime } from "../src/execution-runtime";
import type { ThreadsViewHost } from "../src/features/threads/view/session";
import type { ThreadsRuntimeView } from "../src/features/threads/view/view.obsidian";
import type { ServerNotification } from "../src/generated/app-server/ServerNotification";
import type { RateLimitSnapshot } from "../src/generated/app-server/v2/RateLimitSnapshot";
import { DEFAULT_SETTINGS } from "../src/settings/preferences";
import type { FakeTransport } from "./app-server/connection/fake-transport";
import { model } from "./settings/test-support";
import { installAppServerTransport } from "./support/app-server-transport";
import { deferred } from "./support/async";
import { panelThreadFixture } from "./support/panel-thread";
import { attachChatHost } from "./support/plugin-fixtures";
import { threadListClient, threadListRecord } from "./support/thread-catalog";
import { threadGoalFixture } from "./support/thread-goal";

const rateLimitSnapshot = {
  limitId: "codex",
  limitName: "Codex",
  normalModelSlug: null,
  primary: null,
  secondary: null,
  credits: null,
  individualLimit: null,
  spendControlReached: null,
  planType: null,
  rateLimitReachedType: null,
} satisfies RateLimitSnapshot;
const initialize = vi.fn();
const rpcRequest = vi.fn();
let transport: FakeTransport;

describe("CodexExecutionRuntime", () => {
  beforeEach(() => {
    installAppServerTransport((_options, nextTransport) => {
      transport = nextTransport;
      return (request) => (request.method === "initialize" ? initialize(request.params) : rpcRequest(request.method, request.params));
    });
    initialize.mockReset().mockResolvedValue({ codexHome: "/tmp/codex", platformFamily: "unix", platformOs: "macos", userAgent: "test" });
    rpcRequest.mockReset().mockImplementation((method: string) => {
      throw new Error(`Unexpected app-server request: ${method}`);
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it("replaces the open native thread picker and closes the replacement on disposal", async () => {
    const list = threadListClient(async () => [threadListRecord({ id: "thread" })]);
    rpcRequest.mockImplementation(list.request);
    const open = vi.spyOn(Modal.prototype, "open");
    const close = vi.spyOn(Modal.prototype, "close");
    const runtime = executionRuntime();
    runtime.openThreadPicker();
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    runtime.openThreadPicker();
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    const [first, second] = open.mock.contexts;
    expect(close).toHaveBeenCalledOnce();
    expect(close.mock.contexts[0]).toBe(first);
    expect(second).not.toBe(first);
    runtime.dispose();
    expect(close).toHaveBeenCalledTimes(2);
    expect(close.mock.contexts[1]).toBe(second);
  });

  it("prevents overlapping archives of the same thread across chat and Threads", async () => {
    const archived = deferred<object>();
    rpcRequest.mockReturnValue(archived.promise);
    const runtime = executionRuntime();
    const chat = attachChatHost(runtime);
    const threads = attachThreadsHost(runtime);
    const changed = vi.fn();
    const unsubscribe = threads.threadActivity.subscribe(changed);

    const first = chat.threadMutations.archiveThread("thread", { saveMarkdown: false });
    await vi.waitFor(() => expect(rpcRequest).toHaveBeenCalledOnce());
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ archiveBlockedThreadIds: new Set(["thread"]) }));
    await expect(threads.threadMutations.archiveThread("thread", { saveMarkdown: false })).rejects.toThrow(
      "An operation is already in progress.",
    );
    archived.resolve({});
    await expect(first).resolves.toEqual({ kind: "archived", exportedPath: null });
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ archiveBlockedThreadIds: new Set() }));
    expect(rpcRequest).toHaveBeenCalledExactlyOnceWith("thread/archive", { threadId: "thread" });
    unsubscribe();
    runtime.dispose();
  });

  it("stops publishing thread facts after disposal", () => {
    const onThreadFacts = vi.fn();
    const runtime = executionRuntime(onThreadFacts);
    const facts = attachChatHost(runtime).threadFacts;

    facts.apply({ type: "thread-archived", threadId: "before-dispose" });
    runtime.dispose();
    facts.apply({ type: "thread-archived", threadId: "after-dispose" });

    expect(onThreadFacts).toHaveBeenCalledExactlyOnceWith([{ type: "thread-archived", threadId: "before-dispose" }]);
  });

  it("shares one initialized connection for settings reads and chat mutations", async () => {
    vi.when(rpcRequest, { onUnmatched: "throw" })
      .calledWith("model/list", expect.anything())
      .thenResolve({ data: [model("available-model")], nextCursor: null })
      .calledWith("thread/archive", { threadId: "thread" })
      .thenResolve({});
    const runtime = executionRuntime();
    const chat = attachChatHost(runtime);

    await expect(runtime.settingsResources.queries.fetchModels()).resolves.toMatchObject([{ model: "available-model" }]);
    await expect(chat.threadMutations.archiveThread("thread", { saveMarkdown: false })).resolves.toMatchObject({ kind: "archived" });

    expect(rpcRequest).toHaveBeenCalledWith("thread/archive", { threadId: "thread" });
    expect(initialize).toHaveBeenCalledExactlyOnceWith({
      clientInfo: { name: "obsidian_codex_panel", title: "Codex Panel", version: manifest.version },
      capabilities: { ...compatibility.codexAppServer.initialize.capabilities, requiredHumanApproval: true },
    });
    runtime.dispose();
  });

  it("blocks archive for matching pending or running panels while allowing unrelated activity", async () => {
    rpcRequest.mockResolvedValue({});
    const activities: PanelThreadActivity[] = [];
    const runtime = executionRuntime(vi.fn(), () => activities);
    const chat = attachChatHost(runtime);
    const changed = vi.fn();
    const unsubscribe = chat.threadActivity.subscribe(changed);
    for (const [pending, running] of [
      [true, false],
      [false, true],
    ] as const) {
      activities.splice(0, activities.length, { threadId: "thread", lastFocused: false, pending, turnBusy: running, unread: false });
      runtime.notifyPanelActivityChanged();
      expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ archiveBlockedThreadIds: new Set(["thread"]) }));
      await expect(chat.threadMutations.archiveThread("thread", { saveMarkdown: false })).resolves.toEqual({
        kind: "blocked",
        reason: "thread-busy",
        exportedPath: null,
      });
      expect(rpcRequest).not.toHaveBeenCalled();
    }
    const fork = panelThreadFixture({ id: "fork" });
    const replacement = chat.threadCatalog.beginReplacement("thread", "create");
    replacement.attach(fork);
    activities.splice(0, activities.length, { threadId: fork.id, lastFocused: true, pending: true, turnBusy: true, unread: false });
    runtime.notifyPanelActivityChanged();
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ archiveBlockedThreadIds: new Set([fork.id]) }));
    await expect(chat.threadMutations.archiveThread("thread", { saveMarkdown: false })).resolves.toEqual({
      kind: "archived",
      exportedPath: null,
    });
    expect(rpcRequest).toHaveBeenCalledExactlyOnceWith("thread/archive", { threadId: "thread" });
    replacement.finish(true);
    unsubscribe();
    runtime.dispose();
  });

  it("publishes descendant lifecycle notifications once from the context owner", async () => {
    const onThreadFacts = vi.fn();
    await executionRuntime(onThreadFacts).appServerConnection.withClient(async () => undefined);

    notify({ method: "skills/changed", params: {} });
    notify({
      method: "thread/archived",
      params: { threadId: "descendant" },
    });

    expect(onThreadFacts).toHaveBeenCalledExactlyOnceWith([{ type: "thread-archived", threadId: "descendant" }]);
  });

  it("updates the Chat and Settings catalogs as thread lifecycle notifications arrive", async () => {
    const threadId = "thread";
    const thread = threadListRecord({ id: threadId, name: "Original title" });
    rpcRequest.mockImplementation(threadListClient(async (archived) => (archived ? [] : [thread])).request);
    const runtime = executionRuntime();
    const chat = attachChatHost(runtime).threadCatalog;
    const settings = runtime.settingsResources.threadCatalog;
    await Promise.all([chat.fetchActiveThreads(), settings.refreshArchivedThreads()]);

    notify({ method: "thread/name/updated", params: { threadId, threadName: "  New   title  " } });
    expect(chat.activeThreadsSnapshot()).toMatchObject([{ id: threadId, name: "New title" }]);
    for (const unpinnedSection of [null, "custom-section"]) {
      notify({ method: "thread/section/changed", params: { threadId, sectionId: BUILT_IN_PINNED_THREAD_SECTION_ID } });
      expect(chat.activeThreadsSnapshot()?.[0]?.isPinned).toBe(true);
      notify({ method: "thread/section/changed", params: { threadId, sectionId: unpinnedSection } });
      expect(chat.activeThreadsSnapshot()?.[0]?.isPinned).toBeFalsy();
    }

    notify({ method: "thread/archived", params: { threadId } });
    expect(chat.activeThreadsSnapshot()).toEqual([]);
    expect(settings.archivedThreadsSnapshot()).toMatchObject([{ id: threadId, archived: true, name: "New title" }]);
    notify({ method: "thread/unarchived", params: { threadId } });
    expect(chat.activeThreadsSnapshot()).toMatchObject([{ id: threadId, archived: false, name: "New title" }]);
    expect(settings.archivedThreadsSnapshot()).toEqual([]);
    notify({ method: "thread/archived", params: { threadId } });
    notify({ method: "thread/deleted", params: { threadId } });
    expect(chat.activeThreadsSnapshot()).toEqual([]);
    expect(settings.archivedThreadsSnapshot()).toEqual([]);
    runtime.dispose();
  });

  it("reuses hydrated metadata across chat panels in one execution context", async () => {
    mockMetadataRequests();
    const runtime = executionRuntime();
    const first = attachChatHost(runtime);
    const second = attachChatHost(runtime);

    await first.appServerQueries.ensureAppServerMetadata();
    expect(rpcRequest).toHaveBeenCalledWith("skills/list", { cwds: ["/vault"], forceReload: false });
    rpcRequest.mockClear();
    await second.appServerQueries.ensureAppServerMetadata();
    expect(second.appServerQueries.metadataDiagnosticsSnapshot().probes.skills.status).toBe("ok");
    expect(rpcRequest).not.toHaveBeenCalled();
  });

  it("owns tool inventory and its notification revalidation once per execution context", async () => {
    mockToolInventoryRequests();
    const runtime = executionRuntime();
    const first = attachChatHost(runtime);
    const second = attachChatHost(runtime);

    const unsubscribeFirst = first.toolInventoryQueries.observe("thread", () => undefined);
    const unsubscribeSecond = second.toolInventoryQueries.observe("thread", () => undefined);
    await first.toolInventoryQueries.ensure("thread");
    expect(rpcRequest).toHaveBeenCalledTimes(2);
    rpcRequest.mockClear();

    notify({
      method: "mcpServer/oauthLogin/completed",
      params: { name: "github", threadId: "thread", success: true },
    });

    await vi.waitFor(() => expect(rpcRequest).toHaveBeenCalledOnce());
    expect(rpcRequest).toHaveBeenCalledWith("mcpServerStatus/list", expect.objectContaining({ threadId: "thread" }));
    notify({
      method: "mcpServer/startupStatus/updated",
      params: {
        threadId: "thread",
        name: "github",
        status: "failed",
        error: "missing token",
        environmentId: "tools",
        failureReason: "reauthenticationRequired",
      },
    });
    await vi.waitFor(() => {
      expect(first.toolInventoryQueries.snapshot("thread")?.mcpDiagnostics).toMatchObject([
        { name: "github", connectionStatus: "failed", message: "missing token" },
      ]);
      expect(second.toolInventoryQueries.snapshot("thread")?.mcpDiagnostics).toMatchObject([
        { name: "github", connectionStatus: "failed", message: "missing token" },
      ]);
    });
    rpcRequest.mockClear();
    notify({ method: "app/list/updated", params: { data: [] } });
    await vi.waitFor(() => expect(rpcRequest).toHaveBeenCalledOnce());
    expect(rpcRequest).toHaveBeenCalledWith("mcpServerStatus/list", expect.objectContaining({ threadId: "thread" }));
    unsubscribeFirst();
    unsubscribeSecond();
  });

  it("updates thread goal cache even when no panel lease receives the notification", async () => {
    const runtime = executionRuntime();
    const chat = attachChatHost(runtime);
    await runtime.appServerConnection.withClient(async () => undefined);
    const previous = threadGoalFixture({ objective: "Old" });
    const next = threadGoalFixture({ objective: "Latest" });
    notify({
      method: "thread/goal/updated",
      params: { threadId: "thread", turnId: null, goal: { ...previous, createdAt: 1, updatedAt: 1 } },
    });

    notify({
      method: "thread/goal/updated",
      params: { threadId: "thread", turnId: null, goal: { ...next, createdAt: 1, updatedAt: 1 } },
    });

    expect(chat.threadGoalQueries.snapshot("thread")).toEqual(next);
    notify({ method: "thread/goal/cleared", params: { threadId: "thread" } });
    expect(chat.threadGoalQueries.snapshot("thread")).toBeNull();
  });

  it.each([
    { notification: { method: "skills/changed", params: {} }, requestMethod: "skills/list" },
    {
      notification: { method: "account/rateLimits/updated", params: { rateLimits: rateLimitSnapshot } },
      requestMethod: "account/rateLimits/read",
    },
  ] as const)("revalidates used shared metadata once for $notification.method", async ({ notification, requestMethod }) => {
    mockMetadataRequests();
    const runtime = executionRuntime();
    const queries = attachChatHost(runtime).appServerQueries;
    attachChatHost(runtime);
    await queries.ensureAppServerMetadata();
    rpcRequest.mockClear();

    notify(notification);

    await vi.waitFor(() => expect(rpcRequest).toHaveBeenCalledOnce());
    expect(rpcRequest).toHaveBeenCalledWith(
      requestMethod,
      requestMethod === "skills/list" ? { cwds: ["/vault"], forceReload: false } : undefined,
    );
  });

  it("does not fetch metadata solely because an unused resource notification arrived", async () => {
    mockMetadataRequests();
    await executionRuntime().appServerConnection.withClient(async () => undefined);

    notify({ method: "skills/changed", params: {} });
    await nextTask();

    expect(rpcRequest).not.toHaveBeenCalled();
  });

  it("invalidates context queries when the app-server process exits", async () => {
    mockMetadataRequests();
    const queries = attachChatHost(executionRuntime()).appServerQueries;
    await queries.ensureAppServerMetadata();
    rpcRequest.mockClear();

    transport.emitExit();
    await queries.ensureAppServerMetadata();

    expect(initialize).toHaveBeenCalledTimes(2);
    expect(rpcRequest).toHaveBeenCalledWith("config/read", expect.anything());
    expect(rpcRequest).toHaveBeenCalledWith("skills/list", expect.anything());
  });

  it("stops a connected transport when its runtime is disposed", async () => {
    const runtime = executionRuntime();

    await runtime.appServerConnection.withClient(async () => undefined);
    expect(transport.isRunning()).toBe(true);
    runtime.dispose();
    runtime.dispose();
    expect(transport.isRunning()).toBe(false);
  });

  it.each([
    { stage: "connect", cancellation: "runtime" },
    { stage: "completion", cancellation: "caller" },
  ] as const)(
    "disconnects a private structured-turn client on $cancellation cancellation during $stage",
    async ({ stage, cancellation }) => {
      if (stage === "connect") initialize.mockReturnValue(new Promise(() => undefined));
      vi.when(rpcRequest, { onUnmatched: "throw" })
        .calledWith("config/read", expect.anything())
        .thenResolve({ config: {} })
        .calledWith("configRequirements/read", undefined)
        .thenResolve({ requirements: null })
        .calledWith("thread/start", expect.anything())
        .thenResolve({ thread: { id: "helper" } })
        .calledWith("turn/start", expect.anything())
        .thenResolve({ turn: { id: "turn", status: "inProgress", items: [] } });
      const runtime = executionRuntime();
      const controller = new AbortController();
      const options = {
        prompt: "Rewrite this.",
        runtimeSettings: { rewriteSelectionModel: null, rewriteSelectionEffort: null },
        onProgress: vi.fn(),
        signal: controller.signal,
      };
      const request = runtime.generateSelectionRewrite(options);
      await vi.waitFor(() =>
        expect(transport.sent).toContainEqual(expect.objectContaining({ method: stage === "connect" ? "initialize" : "turn/start" })),
      );
      expect(transport.isRunning()).toBe(true);

      if (cancellation === "caller") controller.abort();
      else runtime.dispose();

      await expect(request).rejects.toThrow("Selection rewrite cancelled.");
      expect(transport.isRunning()).toBe(false);
      runtime.dispose();
      await expect(runtime.generateSelectionRewrite(options)).rejects.toThrow("Codex execution runtime is no longer active.");
      expect(transport.isRunning()).toBe(false);
    },
  );
});

function attachThreadsHost(runtime: CodexExecutionRuntime): ThreadsViewHost {
  let host: ThreadsViewHost | null = null;
  const view: ThreadsRuntimeView = {
    attachRuntime: (nextHost) => {
      host = nextHost;
    },
    detachRuntime: vi.fn(),
  };
  runtime.attachThreadsView(view);
  if (!host) throw new Error("Runtime did not attach a threads host");
  return host;
}

function executionRuntime(onThreadFacts = vi.fn(), openPanelActivities = (): readonly PanelThreadActivity[] => []): CodexExecutionRuntime {
  return new CodexExecutionRuntime({
    app: { vault: { configDir: ".obsidian" } } as never,
    context: { codexPath: "codex", vaultPath: "/vault" },
    settings: () => ({ ...DEFAULT_SETTINGS }),
    workspace: { openPanelActivities } as never,
    onThreadFacts,
  });
}

function mockMetadataRequests(): void {
  vi.when(rpcRequest, { onUnmatched: "throw" })
    .calledWith("config/read", expect.anything())
    .thenResolve({ config: {}, layers: null })
    .calledWith("configRequirements/read", undefined)
    .thenResolve({ requirements: null })
    .calledWith("model/list", expect.anything())
    .thenResolve({ data: [] })
    .calledWith("skills/list", expect.anything())
    .thenResolve({ data: [{ cwd: "/vault", errors: [], skills: [] }] })
    .calledWith("permissionProfile/list", expect.anything())
    .thenResolve({ data: [], nextCursor: null })
    .calledWith("account/rateLimits/read", undefined)
    .thenResolve({
      rateLimits: rateLimitSnapshot,
      rateLimitsByLimitId: null,
    });
}

function mockToolInventoryRequests(): void {
  vi.when(rpcRequest, { onUnmatched: "throw" })
    .calledWith("plugin/installed", expect.anything())
    .thenResolve({ marketplaces: [], marketplaceLoadErrors: [] })
    .calledWith("mcpServerStatus/list", expect.anything())
    .thenResolve({ data: [], nextCursor: null });
}

function notify(notification: ServerNotification): void {
  transport.emitLine(notification);
}
