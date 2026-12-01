import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import { createLocalIdSource } from "../../../../../src/features/chat/application/local-id-source";
import { executePanelSlashCommand, type PanelSlashCommandHost } from "../../../../../src/features/chat/application/slash-commands/execute";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { submitComposer } from "../../../../../src/features/chat/application/submission/composer-submit-command";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { threadGoalFixture } from "../../../../support/thread-goal";
import { createThreadActivationFixture } from "../../support/activation";
import { openSideChatFixture, resumedThreadFixture } from "../../support/activation-event";
import { emptyComposerInputSnapshot } from "../../support/composer-input";
import { slashGoalsFixture, slashRuntimeSettingsFixture } from "../../support/slash-command-ports";

function thread(id: string, name: string | null = null): Thread {
  return panelThreadFixture({
    id,
    createdAt: 0,
    updatedAt: 0,
    name,
  });
}

type PanelSlashCommandHostOverrides = Partial<PanelSlashCommandHost>;

function createHost(overrides: PanelSlashCommandHostOverrides = {}) {
  const sessionActor = createChatSessionActor();
  const compactThread = vi.fn().mockResolvedValue(undefined);
  const referThread = vi.fn().mockResolvedValue({ text: "summarize", input: [{ type: "text", text: "summarize" }] });
  const readWebUrl = vi.fn();
  const host: PanelSlashCommandHost = {
    sessionActor,
    listedThreads: () => [],
    connectionAvailable: () => true,
    referThread,
    readWebUrl,
    startNewThread: vi.fn().mockResolvedValue(undefined),
    resumeThread: vi.fn().mockResolvedValue(undefined),
    threadCommands: {
      forkThread: vi.fn().mockResolvedValue(undefined),
      rollbackThread: vi.fn().mockResolvedValue(undefined),
      compactThread,
      archiveThread: vi.fn().mockResolvedValue(undefined),
      renameThread: vi.fn().mockResolvedValue(undefined),
    },
    reconnect: vi.fn().mockResolvedValue(undefined),
    runtimeSettings: slashRuntimeSettingsFixture(),
    goals: slashGoalsFixture(),
    addSystemMessage: vi.fn(),
    addStructuredSystemMessage: vi.fn(),
    statusDetails: () => [],
    permissionDetails: () => [],
    connectionDiagnosticDetails: () => [],
    toolInventoryDetails: vi.fn(() => []),
    modelStatusDetails: () => [],
    effortStatusDetails: () => [],
    ...overrides,
  };
  return { compactThread, host, readWebUrl, referThread, sessionActor };
}

describe("executePanelSlashCommand", () => {
  it.each(["help", "doctor", "reconnect", "clear", "resume"] as const)(
    "executes /%s without first restoring an unavailable saved thread",
    async (command) => {
      const { host, sessionActor } = createHost({
        connectionAvailable: () => command === "resume",
        listedThreads: () => [thread("other", "Other")],
      });
      sessionActor.send({ type: "panel.restored-thread-applied", threadId: "unavailable", fallbackTitle: "Old thread" });
      const { commands: activation, resumeThread: loadSavedThread } = createThreadActivationFixture({ sessionActor });
      const ensureConnected = vi.fn(async () => command === "resume");
      const draft = command === "resume" ? "/resume Other" : `/${command}`;
      const adoptPanelTarget = vi.fn();
      await submitComposer({
        sessionActor,
        localItemIds: createLocalIdSource(),
        resolveFileReference: () => null,
        ensureRestoredThreadLoaded: () => activation.ensureRestoredThreadLoaded(),
        composer: {
          draft,
          claimSubmission: async () => ({
            text: draft,
            inputSnapshot: { ...emptyComposerInputSnapshot(), sourcePath: "" },
            isCurrent: () => true,
            adoptPanelTarget,
            settle: vi.fn(),
          }),
          failActiveSubmissionClaim: vi.fn(),
        },
        slashCommandExecutor: {
          execute: (name, args, snapshot, submission) => executePanelSlashCommand(host, name, args, snapshot, submission),
        },
        turnSubmissionCommand: { sendTurnText: vi.fn() },
        connection: { ensureConnected },
        turnPort: { interruptTurn: vi.fn() },
        status: { setStatus: vi.fn(), addSystemMessage: host.addSystemMessage },
        scroll: { showLatest: vi.fn() },
      });

      expect(adoptPanelTarget.mock.calls).toEqual(command === "clear" ? [[null]] : command === "resume" ? [["other"]] : []);
      expect(loadSavedThread).not.toHaveBeenCalled();
      expect(ensureConnected).toHaveBeenCalledTimes(command === "resume" ? 1 : 0);
      expect(vi.mocked(host.resumeThread).mock.calls).toEqual(command === "resume" ? [["other"]] : []);
      expect(host.reconnect).toHaveBeenCalledTimes(command === "reconnect" ? 1 : 0);
      expect(host.startNewThread).toHaveBeenCalledTimes(command === "clear" ? 1 : 0);
      const expectedDetails = expect.any(Array);
      const expectedMessages = {
        help: [["Available slash commands", expectedDetails]],
        doctor: [["Connection diagnostics", expectedDetails]],
        reconnect: [],
        clear: [],
        resume: [],
      };
      expect(vi.mocked(host.addStructuredSystemMessage).mock.calls).toEqual(expectedMessages[command]);
    },
  );

  it("routes compact through the shared thread action port before a client is connected", async () => {
    const { compactThread, host, sessionActor } = createHost({ connectionAvailable: () => false });
    sessionActor.send(resumedThreadFixture(thread("thread", "Thread")));

    await executePanelSlashCommand(host, "compact", "");

    expect(compactThread).toHaveBeenCalledWith("thread");
  });

  it("routes an empty panel goal command to the goal workflow", async () => {
    const { host } = createHost();

    await executePanelSlashCommand(host, "goal", "set Ship this");

    expect(host.goals.setObjective).toHaveBeenCalledWith("Ship this", expect.objectContaining({ adoptPanelTarget: expect.any(Function) }));
  });

  it("rejects directly typed goal and side-chat commands in a side chat", async () => {
    const openSideChat = vi.fn();
    const { host, sessionActor } = createHost({ openSideChat });
    openSideChatFixture(sessionActor, "side");

    await expect(executePanelSlashCommand(host, "goal", "")).rejects.toThrow("Goals are unavailable in side chats.");
    await expect(executePanelSlashCommand(host, "goal", "set Ship this")).rejects.toThrow("Goals are unavailable in side chats.");
    await expect(executePanelSlashCommand(host, "btw", "")).rejects.toThrow("Side chats cannot be started from another side chat.");

    expect(host.goals.setObjective).not.toHaveBeenCalled();
    expect(openSideChat).not.toHaveBeenCalled();
  });

  it.each([
    { panel: "regular", provenance: { kind: "interactive" } },
    { panel: "subagent", provenance: { kind: "subagent", parentThreadId: "parent" } },
  ] as const)("shows the current goal for /goal in a persistent $panel panel", async ({ provenance }) => {
    const { host, sessionActor } = createHost();
    sessionActor.send(resumedThreadFixture({ ...thread("current"), provenance }));
    vi.mocked(host.goals.activeGoal).mockReturnValue(threadGoalFixture({ threadId: "current", tokensUsed: 42, timeUsedSeconds: 3721 }));

    await expect(executePanelSlashCommand(host, "goal", "")).resolves.toBeUndefined();

    expect(host.addStructuredSystemMessage).toHaveBeenCalledWith("Thread goal", [
      {
        auditFacts: [
          { key: "status", value: "active" },
          { key: "objective", value: "Finish" },
          { key: "tokens", value: "42" },
          { key: "elapsed", value: "1h 2m" },
        ],
      },
    ]);
    expect(host.goals.setObjective).not.toHaveBeenCalled();
  });

  it("keeps directly typed compact available in a side chat", async () => {
    const { compactThread, host, sessionActor } = createHost();
    openSideChatFixture(sessionActor, "side");

    await executePanelSlashCommand(host, "compact", "");

    expect(compactThread).toHaveBeenCalledWith("side");
  });

  it("does not publish async slash output after its initiating target becomes stale", async () => {
    const details = deferred<[]>();
    const toolInventoryDetails = vi.fn(() => details.promise);
    const { host } = createHost({ toolInventoryDetails });
    let current = true;

    const executing = executePanelSlashCommand(host, "tools", "", undefined, {
      isCurrent: () => current,
      adoptPanelTarget: vi.fn(),
    });
    await vi.waitFor(() => expect(toolInventoryDetails).toHaveBeenCalledOnce());
    current = false;
    details.resolve([]);
    await executing;

    expect(host.addStructuredSystemMessage).not.toHaveBeenCalled();
  });

  it("sends the matching non-active thread as context when the active title also matches /refer", async () => {
    const active = thread("active", "Alpha plan");
    const other = thread("other", "Alpha background");
    const { host, sessionActor, referThread } = createHost({ listedThreads: () => [active, other] });
    sessionActor.send(resumedThreadFixture(active));
    const inputSnapshot = { ...emptyComposerInputSnapshot(), sourcePath: "snapshot.md" };
    const prepared = {
      text: "Summarize",
      input: [
        { type: "text", text: "Summarize" },
        { type: "additionalContext", key: "codex_panel_referenced_thread", kind: "untrusted", value: "Other conversation" },
      ],
    } as const;
    referThread.mockResolvedValue(prepared);

    const result = await executePanelSlashCommand(host, "refer", "Alpha Summarize", inputSnapshot);

    expect(referThread).toHaveBeenCalledExactlyOnceWith(other, "Summarize", inputSnapshot);
    expect(result).toEqual({ sendInput: prepared });
  });
});
