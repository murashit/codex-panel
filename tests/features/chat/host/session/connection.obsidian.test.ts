import type { App } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import type { AppServerClient } from "../../../../../src/app-server/connection/client";
import type { ConnectionManagerHandlers } from "../../../../../src/app-server/connection/connection-manager";
import {
  AppServerContextConnection,
  type AppServerContextConnectionLease,
  type AppServerContextConnectionLeaseHandlers,
} from "../../../../../src/app-server/connection/context-connection";
import type { ServerRequest } from "../../../../../src/app-server/connection/rpc-messages";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { restoredTurn } from "../../../../../src/features/chat/application/turns/turn-state";
import { createSessionConnection } from "../../../../../src/features/chat/host/session/connection";
import { deferred, waitForAsyncWork } from "../../../../support/async";
import { userInputRequestFixture } from "../../../../support/server-requests";
import { markdownFileFixture } from "../../../../support/vault-file";
import { sessionFixture } from "../../support/state";

type SessionConnectionHost = Parameters<typeof createSessionConnection>[0];
type SessionConnectionInput = Parameters<typeof createSessionConnection>[1];

describe("session connection", () => {
  it("waits for common metadata refresh before ensuring the session models", async () => {
    const fixture = sessionConnectionFixture();
    await fixture.connect();
    const commonRefresh = deferred<void>();
    vi.mocked(fixture.metadata.refreshAppServerMetadata).mockReturnValueOnce(commonRefresh.promise);
    vi.mocked(fixture.ensureModels).mockClear();
    const refreshing = fixture.refreshStatus();
    await waitForAsyncWork(() => expect(fixture.metadata.refreshAppServerMetadata).toHaveBeenCalledOnce());
    expect(fixture.ensureModels).not.toHaveBeenCalled();
    commonRefresh.resolve();
    await refreshing;
    expect(fixture.ensureModels).toHaveBeenCalledOnce();
    fixture.deactivate();
  });

  it("answers wikilink tool calls through the host resolver", async () => {
    const getFirstLinkpathDest = vi.fn(() => markdownFileFixture("topics/Alpha.md"));
    const fixture = sessionConnectionFixture(undefined, {
      metadataCache: { getFirstLinkpathDest },
    } as unknown as App);
    await fixture.connect();
    const response = callPanelTool(fixture, "resolve_wikilinks", { sourcePath: "notes/source.md", wikilinks: ["[[Alpha#Heading|note]]"] });
    expect(response).toMatchObject({ success: true, contentItems: [{ type: "inputText" }] });
    expect(JSON.parse(response.contentItems[0].text)).toMatchObject({
      sourcePath: "notes/source.md",
      results: [
        {
          query: "[[Alpha#Heading|note]]",
          status: "resolved",
          linkpath: "Alpha",
          subpath: "#Heading",
          displayText: "note",
          resolvedPath: "topics/Alpha.md",
        },
      ],
    });
    expect(getFirstLinkpathDest).toHaveBeenCalledExactlyOnceWith("Alpha", "notes/source.md");
    fixture.deactivate();
  });
  it.each([
    { tool: "list_outgoing_notes", notePath: "A.md", paths: ["B.md"] },
    { tool: "list_backlink_notes", notePath: "B.md", paths: ["A.md", "C.md"] },
    { tool: "list_outgoing_notes", notePath: "B.md", paths: [] },
    { tool: "list_backlink_notes", notePath: "Missing.md", paths: null },
  ])("answers $tool for $notePath using resolved Markdown links", async ({ tool, notePath, paths }) => {
    const files = new Map(["A.md", "B.md", "C.md", "D.md", "photo.png"].map((path) => [path, { path, extension: path.split(".").pop() }]));
    const fixture = sessionConnectionFixture(undefined, {
      vault: { getFileByPath: (path: string) => files.get(path) },
      metadataCache: { resolvedLinks: { "D.md": { "A.md": 1 }, "C.md": { "B.md": 1 }, "A.md": { "B.md": 2, "photo.png": 1 } } },
    } as unknown as App);
    await fixture.connect();
    const response = callPanelTool(fixture, tool, { notePath });
    expect(response.success).toBe(paths !== null);
    const text = response.contentItems[0].text;
    const result = response.success ? JSON.parse(text) : { error: text };
    expect(result).toMatchObject(paths === null ? { error: `Markdown note not found: ${notePath}` } : { notePath, paths });
    fixture.deactivate();
  });
  it.each(["reset", "exit", "close"] as const)("settles input but preserves approvals on presentation close (%s)", async (boundary) => {
    const fixture = sessionConnectionFixture();
    await fixture.connect();
    const input = { respond: vi.fn(), reject: vi.fn() };
    const approval = { respond: vi.fn(), reject: vi.fn() };
    fixture.deliver(userInputRequest(1), input);
    fixture.deliver(commandApprovalRequest(2, "thread-active", "turn-active"), approval);
    fixture.sessionActor.send({ type: "panel.view-state-cleared" });
    const close = boundary === "exit" ? fixture.exit : boundary === "close" ? fixture.deactivate : fixture.invalidate;
    close();
    close();
    fixture.resolveUserInput(1, { note: "Continue" });
    fixture.resolveApproval(2, "accept");
    expect(input.respond).not.toHaveBeenCalled();
    expect(input.reject).toHaveBeenCalledExactlyOnceWith(-32000, "Codex Panel disconnected before the request was answered.");
    expect(approval.respond).not.toHaveBeenCalled();
    expect(approval.reject.mock.calls).toEqual(
      boundary === "close" ? [] : [[-32000, "Codex Panel disconnected before the request was answered."]],
    );
  });

  it("leaves approvals with Codex across unsubscribe and answers only after resume replay and user choice", async () => {
    let handlers: ConnectionManagerHandlers | undefined;
    const approval = commandApprovalRequest(7, "thread-active", "turn-active");
    const original = { respond: vi.fn(), reject: vi.fn() };
    const late = { respond: vi.fn(), reject: vi.fn() };
    const replayed = { respond: vi.fn(), reject: vi.fn() };
    const request = vi.fn(async (method: string) => {
      if (method === "thread/resume") handlers?.onServerRequest(approval, replayed);
      return {};
    });
    const client = { request } as unknown as AppServerClient;
    const disconnect = vi.fn();
    const shared = new AppServerContextConnection(
      "codex",
      "/vault",
      { clientInfo: { name: "test", title: "Test", version: "0" }, capabilities: { experimentalApi: true, requestAttestation: false } },
      { onNotification: () => false, onSubscriptionError: vi.fn(), onExit: vi.fn() },
      {
        connect: async (next) => {
          handlers = next;
          return { codexHome: "/codex", platformFamily: "unix", platformOs: "macos", userAgent: "test" };
        },
        currentClient: () => client,
        disconnect,
      },
    );
    const lease = shared.createLease();
    lease.recordThreadSubscription("thread-active", client);
    const first = sessionConnectionFixture(lease);
    await first.connect();
    handlers?.onServerRequest(approval, original);
    expect(first.sessionActor.getSnapshot().context.requests.approvals).toHaveLength(1);
    first.sessionActor.send({ type: "panel.disposed" });
    first.deactivate();
    lease.disconnect();
    await waitForAsyncWork(() =>
      expect(request).toHaveBeenCalledWith("thread/unsubscribe", { threadId: "thread-active" }, expect.anything()),
    );
    handlers?.onServerRequest(approval, late);
    first.resolveApproval(7, "cancel");
    for (const responder of [original, late]) {
      expect(responder.respond).not.toHaveBeenCalled();
      expect(responder.reject).not.toHaveBeenCalled();
    }
    expect(disconnect).not.toHaveBeenCalled();

    const second = sessionConnectionFixture(shared.createLease());
    await second.connect();
    await waitForAsyncWork(() => expect(second.sessionActor.getSnapshot().context.requests.approvals).toHaveLength(1));
    expect(request).toHaveBeenCalledWith("thread/resume", { threadId: "thread-active", excludeTurns: true });
    expect(replayed.respond).not.toHaveBeenCalled();
    expect(replayed.reject).not.toHaveBeenCalled();
    const action = second.sessionActor
      .getSnapshot()
      .context.requests.approvals[0]?.actionOptions?.find((option) => option.action.intent === "cancel")?.action;
    if (!action) throw new Error("Expected an offered cancellation action");
    second.resolveApproval(7, action);
    expect(replayed.respond).toHaveBeenCalledExactlyOnceWith({ decision: "cancel" });
    shared.dispose();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("does not carry a completed approval decision across connection invalidation", async () => {
    const fixture = sessionConnectionFixture();
    await fixture.connect();
    const parentResponder = { respond: vi.fn(), reject: vi.fn() };
    fixture.deliver(commandApprovalRequest(1, "thread-active", "turn-active"), parentResponder);
    const action = fixture.sessionActor.getSnapshot().context.requests.approvals[0]?.actionOptions?.[0]?.action;
    if (!action) throw new Error("Expected an offered approval action");
    fixture.resolveApproval(1, action);

    fixture.invalidate();
    fixture.sessionActor.send({ type: "subagent-activity.tracked", threadId: "child", parentTurnId: "turn-active" });
    fixture.sessionActor.send({
      type: "subagent-activity.runtime-fact",
      threadId: "child",
      fact: { type: "turn.started", threadId: "child", turnId: "child-turn" },
    });
    const childResponder = { respond: vi.fn(), reject: vi.fn() };
    fixture.deliver(commandApprovalRequest(2, "child", "child-turn"), childResponder);

    expect(childResponder.respond).not.toHaveBeenCalled();
    expect(fixture.sessionActor.getSnapshot().context.requests.approvals).toHaveLength(1);
  });
});

function callPanelTool(fixture: ReturnType<typeof sessionConnectionFixture>, tool: string, args: Record<string, string | string[]>) {
  const respond = vi.fn();
  fixture.deliver(
    {
      id: 31,
      method: "item/tool/call",
      params: { threadId: "thread-active", turnId: "turn-active", callId: "tool-call", namespace: "codex_panel", tool, arguments: args },
    },
    { respond, reject: vi.fn() },
  );
  expect(respond).toHaveBeenCalledOnce();
  return respond.mock.calls[0]?.[0];
}

function sessionConnectionFixture(lease?: AppServerContextConnectionLease, app = {} as App) {
  let connected = false;
  let handlers: AppServerContextConnectionLeaseHandlers | null = null;
  const addSystemMessage = vi.fn();
  const sessionActor = createChatSessionActor(
    sessionFixture({
      activeThread: { id: "thread-active" },
      activeTurn: { lifecycle: restoredTurn("turn-active") },
    }),
  );
  const host: SessionConnectionHost = {
    environment: {
      obsidian: { app },
      plugin: {
        appServerQueries: {
          ensureAppServerMetadata: vi.fn().mockResolvedValue(undefined),
          refreshAppServerMetadata: vi.fn().mockResolvedValue(undefined),
        },
        toolInventoryQueries: {
          refresh: async () => ({
            plugins: [],
            pluginsError: null,
            mcpServers: [],
            mcpDiagnostics: [],
            mcpError: null,
          }),
        },
        threadCatalog: {
          fetchActiveThreads: async () => [],
          refreshActiveThreads: vi.fn().mockResolvedValue(undefined),
        },
        appServerContext: { codexPath: "codex", vaultPath: "/vault" },
      },
    },
    sessionActor,
    canConnect: () => true,
    invalidateThreadWork: vi.fn(),
    refreshTabHeader: vi.fn(),
  };
  const input: SessionConnectionInput = {
    ensureModels: vi.fn().mockResolvedValue(undefined),
    threadReadState: { receive: vi.fn() },
    connection: lease ?? {
      connect: async (nextHandlers: AppServerContextConnectionLeaseHandlers) => {
        handlers = nextHandlers;
        connected = true;
        return { codexHome: "/codex", platformFamily: "unix", platformOs: "macos", userAgent: "test" };
      },
      isConnected: () => connected,
      currentClient: () => null,
      updateThreadSubscriptions: vi.fn(),
      recordThreadSubscription: vi.fn(),
      withThreadActivation: async (_threadId, operation) => operation(),
      disconnect: () => {
        connected = false;
      },
    },
    localItemIds: {
      next: (prefix: string) => `${prefix}-1`,
    },
    status: {
      set: vi.fn(),
      addSystemMessage,
    },
    autoTitleCoordinator: {
      maybeAutoTitleThread: vi.fn(),
      resetThreadTurnPresence: vi.fn(),
    },
  };
  const connection = createSessionConnection(host, input);
  return {
    metadata: host.environment.plugin.appServerQueries,
    ensureModels: input.ensureModels,
    refreshStatus: () => connection.coordinator.refreshStatusPanel(),
    addSystemMessage,
    sessionActor,
    connect: () => connection.coordinator.ensureConnected(),
    deliver: (request: ServerRequest, responder: Parameters<AppServerContextConnectionLeaseHandlers["onServerRequest"]>[1]) => {
      if (!handlers) throw new Error("Expected connection handlers.");
      handlers.onServerRequest(request, responder);
    },
    resolveUserInput: (requestId: number, answers: Record<string, string>) => {
      for (const [key, value] of Object.entries(answers))
        connection.inboundHandler.pendingRequests.setUserInputDraft(requestId, `${requestId}:${key}`, value);
      connection.inboundHandler.pendingRequests.resolveUserInput(requestId);
    },
    resolveApproval: connection.inboundHandler.pendingRequests.resolveApproval.bind(connection.inboundHandler.pendingRequests),
    invalidate: connection.invalidateConnectionScope,
    deactivate: connection.deactivate,
    exit: () => handlers?.onExit(),
  };
}

function userInputRequest(id: number) {
  return userInputRequestFixture(id, { isBlocking: true });
}

function commandApprovalRequest(
  id: number,
  threadId: string,
  turnId: string,
): Extract<ServerRequest, { method: "item/commandExecution/requestApproval" }> {
  return {
    id,
    method: "item/commandExecution/requestApproval",
    params: {
      kind: "command",
      command: "npm test",
      cwd: "/vault",
      threadId,
      turnId,
      itemId: "shared-command",
      approvalId: null,
      environmentId: null,
      startedAtMs: 1,
      reason: null,
      commandActions: [],
      proposedExecpolicyAmendment: null,
      proposedNetworkPolicyAmendments: [],
      availableDecisions: ["accept", "acceptForSession", "decline", "cancel"],
    },
  };
}
