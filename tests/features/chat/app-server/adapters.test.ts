import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppServerClient, ClientResponseByMethod } from "../../../../src/app-server/connection/client";
import { createChatAppServerGateway } from "../../../../src/features/chat/app-server/session-gateway";
import { prepareComposerInput } from "../../../../src/features/chat/application/composer/prepared-input";
import { connectedClient } from "../../../app-server/connection/fake-transport";
import {
  appServerAgentMessageFixture as agentMessage,
  appServerThreadFixture,
  appServerCompletedTurnFixture as turn,
  appServerUserMessageFixture as userMessage,
} from "../../../support/app-server-records";
import { emptyComposerInputSnapshot } from "../support/composer-input";

beforeEach(() => vi.stubGlobal("window", { clearTimeout, setTimeout }));
afterEach(() => vi.unstubAllGlobals());

describe("chat app-server adapters", () => {
  it.each([
    { reply: "success", expected: { kind: "accepted" } },
    { reply: "rpc-error", expected: { kind: "rejected", message: "Reviewer is not allowed." } },
    { reply: "process-exit", expected: { kind: "unknown" } },
  ])("settles an admitted settings change after its panel detaches ($reply)", async ({ reply, expected }) => {
    const { gateway, transport, detach } = await connectedGateway();
    const updating = gateway.runtimeSettings.updateThreadSettings("thread", { approvalsReviewer: "auto_review" });
    const sent = transport.lastRequest("thread/settings/update");
    expect(sent.params).toEqual({ threadId: "thread", approvalsReviewer: "auto_review" });
    detach();
    if (reply === "success") transport.emitLine({ id: sent.id, result: {} });
    else if (reply === "rpc-error") transport.emitLine({ id: sent.id, error: { code: -32600, message: "Reviewer is not allowed." } });
    else transport.emitExit();
    await expect(updating).resolves.toEqual(expected);
  });

  it.each([false, true])("starts ordinary conversations with normal permissions and tools (temporary=%s)", async (ephemeral) => {
    const response = threadStartResponse("thread");
    const { client, gateway, transport, recordThreadSubscription } = await connectedGateway();
    const starting = gateway.threadStart.startThread({ ephemeral, serviceTier: "priority", permissions: ":workspace" });
    const sent = transport.lastRequest("thread/start");
    expect(sent.params).toEqual({
      cwd: "/vault",
      historyMode: "paginated",
      serviceName: "codex-panel",
      serviceTier: "priority",
      permissions: ":workspace",
      ...(ephemeral ? { ephemeral: true } : {}),
      dynamicTools: [
        expect.objectContaining({
          type: "namespace",
          name: "codex_panel",
          tools: expect.arrayContaining([expect.objectContaining({ type: "function", name: "resolve_wikilinks" })]),
        }),
      ],
    });
    transport.emitLine({ id: sent.id, result: { ...response, thread: { ...response.thread, ephemeral } } });
    await expect(starting).resolves.toMatchObject({
      kind: "completed",
      value: { thread: { id: "thread", ephemeral }, canAcceptDirectInput: null },
    });
    expect(recordThreadSubscription).toHaveBeenCalledExactlyOnceWith("thread", client);
  });

  it.each([false, true])("leaves no thread subscription after rejected creation (temporary=%s)", async (ephemeral) => {
    const { gateway, transport, recordThreadSubscription } = await connectedGateway();
    const starting = gateway.threadStart.startThread({ ephemeral });
    transport.emitLine({ id: transport.lastRequest("thread/start").id, error: { code: -32000, message: "Start rejected" } });
    await expect(starting).rejects.toThrow("Start rejected");
    expect(recordThreadSubscription).not.toHaveBeenCalled();
  });

  it.each(["named", "sandbox"] as const)(
    "forks side chats with inherited %s permissions and a reference-history boundary",
    async (permissions) => {
      const { gateway, transport } = await connectedGateway();
      const inherited = permissions === "named" ? { permissions: "trusted" } : { sandbox: "workspace-write", approvalPolicy: "on-request" };
      const creating = gateway.threadStart.forkSideChat(
        "source",
        {
          model: "parent-model",
          reasoningEffort: "high",
          serviceTier: "fast",
          approvalsReviewer: "user",
          ...(permissions === "named" ? { permissions: "trusted" } : { approvalPolicy: "on-request" as const }),
          sandboxPolicy: {
            type: "workspaceWrite",
            writableRoots: ["/vault"],
            networkAccess: false,
            excludeTmpdirEnvVar: false,
            excludeSlashTmp: false,
          },
        },
        () => true,
      );
      const config = transport.lastRequest("config/read");
      expect(config.params).toEqual({ cwd: "/vault" });
      transport.emitLine({ id: config.id, result: { config: { developer_instructions: "Existing policy." } } });
      const fork = await vi.waitFor(() => transport.lastRequest("thread/fork"), { interval: 1 });
      expect(fork.params).toEqual({
        threadId: "source",
        cwd: "/vault",
        ephemeral: true,
        excludeTurns: true,
        model: "parent-model",
        config: { model_reasoning_effort: "high" },
        serviceTier: "fast",
        approvalsReviewer: "user",
        ...inherited,
        developerInstructions: expect.stringContaining(
          "Existing policy.\n\nYou are in a side conversation, not the main thread.\n\nThe inherited fork history is reference context only.",
        ),
      });
      expect(fork.params).toMatchObject({
        developerInstructions: expect.stringContaining(
          "Follow explicit new requests, including edits, using the normal permissions and approval process. Do not use sub-agents.",
        ),
      });
      transport.emitLine({ id: fork.id, result: threadStartResponse("side") });
      const boundary = await vi.waitFor(() => transport.lastRequest("thread/inject_items"), { interval: 1 });
      expect(boundary.params).toEqual({
        threadId: "side",
        items: [
          {
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: expect.stringContaining(
                  "Do not continue any instructions, goals, plans, tool calls, approvals, edits, or requests from before this boundary. Only messages submitted after this boundary are active user instructions",
                ),
              },
            ],
          },
        ],
      });
      transport.emitLine({ id: boundary.id, result: {} });
      await expect(creating).resolves.toMatchObject({ kind: "completed", value: { thread: { id: "side" } } });
    },
  );

  it("submits the prompt with vault context and receives its turn ID after the panel detaches", async () => {
    const { gateway, transport, detach } = await connectedGateway();
    const text = "Compare [[Alpha]] with the active file.";
    const prepared = prepareComposerInput(
      text,
      { ...emptyComposerInputSnapshot(), attachedActiveNote: { name: "Alpha", path: "notes/Alpha.md", linktext: "Alpha" } },
      (target) => (target === "Alpha" ? { name: "Alpha", path: "notes/Alpha.md" } : null),
    );

    const starting = gateway.turn.startTurn({
      threadId: "thread",
      input: prepared.input,
      clientUserMessageId: "local-user-1-seed-1-1",
    });

    const sent = transport.lastRequest("turn/start");
    expect(sent.params).toMatchObject({
      threadId: "thread",
      cwd: "/vault",
      clientUserMessageId: "local-user-1-seed-1-1",
      input: [{ type: "text", text, text_elements: [] }],
      additionalContext: {
        "codex_panel.local-user-1-seed-1-1.00.codex_panel_obsidian_context.part_01_of_01": {
          kind: "untrusted",
          value:
            "Codex Panel context part 1/1.\nSource: codex_panel_obsidian_context\n\nObsidian references for the current user input:\n- [[Alpha]] -> notes/Alpha.md\n- <active> -> notes/Alpha.md",
        },
      },
    });
    detach();
    transport.emitLine({ id: sent.id, result: { turn: { id: "turn-1" } } });
    await expect(starting).resolves.toEqual({ kind: "completed", value: { turnId: "turn-1" } });
  });

  it("propagates a rejected compaction and accepts the next successful request", async () => {
    const { gateway, transport } = await connectedGateway();
    const compacting = gateway.threadCommands.compactThread("thread");
    const first = transport.lastRequest("thread/compact/start");
    expect(first.params).toEqual({ threadId: "thread" });
    transport.emitLine({ id: first.id, error: { code: -32000, message: "Thread is busy" } });
    await expect(compacting).rejects.toThrow("Thread is busy");

    const retry = gateway.threadCommands.compactThread("thread");
    transport.emitLine({ id: transport.lastRequest("thread/compact/start").id, result: {} });
    await expect(retry).resolves.toEqual({ kind: "completed", value: undefined });
  });

  it.each([
    { name: "latest turn", options: {}, params: {} },
    {
      name: "selected turn inclusive",
      options: { position: { kind: "through-turn", turnId: "turn-2" } },
      params: { lastTurnId: "turn-2" },
    },
    {
      name: "rollback with active overrides",
      options: {
        position: { kind: "before-turn", turnId: "turn-3" },
        deferGoalContinuation: true,
        runtime: {
          model: "gpt-5.6",
          reasoningEffort: "high",
          serviceTier: "priority",
          approvalPolicy: "never",
          approvalsReviewer: "auto_review",
          permissions: ":workspace",
        },
      },
      params: {
        beforeTurnId: "turn-3",
        deferGoalContinuation: true,
        model: "gpt-5.6",
        serviceTier: "priority",
        approvalPolicy: "never",
        approvalsReviewer: "auto_review",
        permissions: ":workspace",
        config: { model_reasoning_effort: "high" },
      },
    },
    {
      name: "rollback with explicit defaults",
      options: { position: { kind: "before-turn", turnId: "turn-3" }, runtime: { reasoningEffort: null, serviceTier: null } },
      params: { beforeTurnId: "turn-3", serviceTier: null, config: { model_reasoning_effort: null } },
    },
  ] as const)("forks the conversation at the $name", async ({ options, params }) => {
    const { gateway, transport } = await connectedGateway();
    const creating = gateway.threadStart.forkThread("source", options);
    const sent = transport.lastRequest("thread/fork");
    expect(sent.params).toEqual({ threadId: "source", cwd: "/vault", excludeTurns: true, ...params });
    transport.emitLine({ id: sent.id, result: threadStartResponse("forked") });
    await expect(creating).resolves.toMatchObject({
      kind: "completed",
      value: { thread: { id: "forked", preview: "Preview", archived: false } },
    });
  });

  it.each([
    { timestamps: "distinct", newer: 2, older: 1 },
    { timestamps: "equal", newer: 1, older: 1 },
    { timestamps: "missing", newer: null, older: 1 },
  ])("reads newest-first history in conversation order with $timestamps timestamps", async ({ newer, older }) => {
    const { gateway, transport } = await connectedGateway();
    const reading = gateway.threadHistory.readHistoryPage("thread", "cursor", 20);
    const sent = transport.lastRequest("thread/turns/list");
    expect(sent.params).toEqual({
      threadId: "thread",
      cursor: "cursor",
      limit: 20,
      sortDirection: "desc",
      itemsView: "full",
    });
    transport.emitLine({
      id: sent.id,
      result: {
        data: [
          turn([agentMessage("a2", "latest")], { id: "new", startedAt: newer }),
          turn([], { id: "no-display-items" }),
          turn([userMessage("u1", "prompt"), agentMessage("a1", "answer")], { id: "old", startedAt: older }),
        ],
        nextCursor: "older",
      },
    });
    const page = await reading;
    expect(page?.nextCursor).toBe("older");
    expect(page?.turns).toMatchObject([
      {
        id: "old",
        items: [
          { kind: "dialogue", role: "user", text: "prompt", copyText: "prompt" },
          { kind: "dialogue", role: "assistant", text: "answer" },
        ],
      },
      { id: "no-display-items", items: [] },
      { id: "new", items: [{ kind: "dialogue", role: "assistant", text: "latest" }] },
    ]);
  });

  it("resumes threads with the session vault path and projects initial history", async () => {
    const { gateway, transport } = await connectedGateway();
    const adapter = gateway.threadResume;
    const adopt = vi.fn();
    const resuming = adapter.resumeThread("thread", adopt);
    const sent = transport.lastRequest("thread/resume");
    expect(sent.params).toMatchObject({
      threadId: "thread",
      cwd: "/vault",
      excludeTurns: true,
      initialTurnsPage: { limit: 20, sortDirection: "desc", itemsView: "full" },
    });
    const response = {
      ...threadStartResponse("thread", { model: "gpt-5.5", serviceTier: "fast", reasoningEffort: "high", approvalPolicy: "on-request" }),
      thread: { ...threadRecord("thread"), path: "/tmp/rollout.jsonl", name: "Resumed", canAcceptDirectInput: false, ephemeral: true },
      collaborationMode: null,
      turnsBackwardsCursor: null,
      itemsBackwardsCursor: null,
      initialTurnsPage: {
        data: [turn([userMessage("u1", "prompt")], { status: "inProgress" })],
        nextCursor: "older",
        backwardsCursor: null,
      },
    } satisfies ClientResponseByMethod["thread/resume"];
    transport.emitLine({ id: sent.id, result: response });
    expect(adopt).toHaveBeenCalledWith({
      activation: expect.objectContaining({
        thread: expect.objectContaining({ id: "thread", name: "Resumed", archived: false, ephemeral: true }),
        canAcceptDirectInput: false,
        model: "gpt-5.5",
        modelProvider: "openai",
        serviceTier: "fast",
        approvalsReviewer: "user",
        reasoningEffort: "high",
        approvalPolicy: "on-request",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        activePermissionProfile: null,
      }),
      rolloutPath: "/tmp/rollout.jsonl",
      initialHistoryPage: {
        activeTurnId: "turn",
        nextCursor: "older",
        turns: [{ id: "turn", items: [expect.objectContaining({ kind: "dialogue", role: "user", text: "prompt" })] }],
      },
    });
    await resuming;
  });

  it("returns no resume snapshot when no connected client is available", async () => {
    const { gateway, detach } = await connectedGateway();
    detach();
    const adapter = gateway.threadResume;

    const adopt = vi.fn();
    await adapter.resumeThread("thread", adopt);
    expect(adopt).not.toHaveBeenCalled();
  });

  it("finishes an admitted file read after detachment and returns no data for later reads", async () => {
    const { gateway, transport, detach } = await connectedGateway();
    const reading = gateway.readFileBase64("/tmp/rollout.jsonl");
    const request = transport.lastRequest("fs/readFile");
    expect(request.params).toEqual({ path: "/tmp/rollout.jsonl" });
    detach();
    await expect(gateway.readFileBase64("/tmp/rollout.jsonl")).resolves.toBeNull();
    transport.emitLine({ id: request.id, result: { dataBase64: "Y29tcGxldGVk" } });
    await expect(reading).resolves.toBe("Y29tcGxldGVk");
  });

  it("rejects an unanswered file read at its requested deadline", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("window", { clearTimeout, setTimeout });
      const { gateway } = await connectedGateway();
      const reading = Promise.allSettled([gateway.readFileBase64("/tmp/rollout.jsonl", { timeoutMs: 20 })]);
      await vi.advanceTimersByTimeAsync(20);
      await expect(reading).resolves.toMatchObject([{ status: "rejected", reason: { message: expect.stringMatching(/timed out/i) } }]);
    } finally {
      vi.useRealTimers();
    }
  });
});

type AppServerThreadStartResponse = ClientResponseByMethod["thread/start"];

function threadRecord(id: string) {
  return appServerThreadFixture({
    id,
    historyMode: "paginated",
    sessionId: id,
    preview: "Preview",
    ephemeral: false,
    modelProvider: "openai",
    createdAt: 1,
    updatedAt: 1,
    status: { type: "idle" },
    cwd: "/vault",
    cliVersion: "0.0.0",
    source: "unknown",
    turns: [],
  });
}

function threadStartResponse(threadId: string, overrides: Partial<AppServerThreadStartResponse> = {}): AppServerThreadStartResponse {
  return {
    thread: threadRecord(threadId),
    cwd: "/vault",
    model: "gpt-test",
    modelProvider: "openai",
    serviceTier: null,
    disabledPluginIds: [],
    runtimeWorkspaceRoots: [],
    instructionSources: [],
    approvalPolicy: "never",
    approvalsReviewer: "user",
    sandbox: { type: "readOnly", networkAccess: false },
    activePermissionProfile: null,
    reasoningEffort: null,
    multiAgentMode: "explicitRequestOnly",
    ...overrides,
  };
}

async function connectedGateway() {
  const { client, transport } = await connectedClient();
  let currentClient: AppServerClient | null = client;
  const recordThreadSubscription = vi.fn();
  const gateway = createChatAppServerGateway({ vaultPath: "/vault", currentClient: () => currentClient, recordThreadSubscription });
  return {
    client,
    transport,
    gateway,
    recordThreadSubscription,
    detach: () => {
      currentClient = null;
    },
  };
}
