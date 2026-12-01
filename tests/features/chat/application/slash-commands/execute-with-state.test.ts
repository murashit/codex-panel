import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import type { PreparedInput } from "../../../../../src/features/chat/application/composer/prepared-input";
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
import { createInput } from "../../support/composer-input-fixture";
import { panelSlashHost } from "./panel-host.test-support";

function thread(id: string, name: string | null = null): Thread {
  return panelThreadFixture({
    id,
    createdAt: 0,
    updatedAt: 0,
    name,
  });
}

function createHost(overrides: Partial<PanelSlashCommandHost> = {}) {
  return panelSlashHost(createChatSessionActor(), overrides);
}

describe("executePanelSlashCommand", () => {
  it.each(["help", "doctor", "reconnect", "clear", "resume"] as const)(
    "executes /%s without first restoring an unavailable saved thread",
    async (command) => {
      const host = createHost({
        connectionAvailable: () => command === "resume",
        listedThreads: () => [thread("other", "Other")],
      });
      host.sessionActor.send({ type: "panel.restored-thread-applied", threadId: "unavailable", fallbackTitle: "Old thread" });
      const { commands: activation, resumeThread: loadSavedThread } = createThreadActivationFixture({ sessionActor: host.sessionActor });
      const ensureConnected = vi.fn(async () => command === "resume");
      const draft = command === "resume" ? "/resume Other" : `/${command}`;
      const { input } = createInput({ sessionActor: host.sessionActor });
      input.setDraft(draft);
      vi.mocked(host.resumeThread).mockImplementation(async (id) => {
        input.setDraft("Next message");
        host.sessionActor.send(resumedThreadFixture(id));
      });
      vi.mocked(host.startNewThread).mockImplementation(async () => {
        input.setDraft("Next message");
        host.sessionActor.send({ type: "active-thread.cleared" });
      });
      await submitComposer({
        sessionActor: host.sessionActor,
        localItemIds: createLocalIdSource(),
        resolveFileReference: () => null,
        ensureRestoredThreadLoaded: () => activation.ensureRestoredThreadLoaded(),
        composer: input,
        slashCommandExecutor: {
          execute: (name, args, snapshot, submission) => executePanelSlashCommand(host, name, args, snapshot, submission),
        },
        turnSubmissionCommand: { sendTurnText: vi.fn() },
        connection: { ensureConnected },
        turnPort: { interruptTurn: vi.fn() },
        status: { setStatus: vi.fn(), addSystemMessage: host.addSystemMessage },
        scroll: { showLatest: vi.fn() },
      });

      expect(input.isSubmissionPreparing()).toBe(false);
      expect(input.draft).toBe(command === "clear" || command === "resume" ? "Next message" : "");
      expect(
        host.sessionActor.getSnapshot().matches(command === "clear" ? "empty" : command === "resume" ? "active" : "awaiting-resume"),
      ).toBe(true);
      expect(loadSavedThread).not.toHaveBeenCalled();
      expect(ensureConnected).toHaveBeenCalledTimes(command === "resume" ? 1 : 0);
      expect(vi.mocked(host.resumeThread).mock.calls).toEqual(command === "resume" ? [["other"]] : []);
      expect(host.reconnect).toHaveBeenCalledTimes(command === "reconnect" ? 1 : 0);
      expect(host.startNewThread).toHaveBeenCalledTimes(command === "clear" ? 1 : 0);
      const expectedMessages = {
        help: [["Available slash commands", expect.any(Array)]],
        doctor: [["Connection diagnostics", expect.any(Array)]],
        reconnect: [],
        clear: [],
        resume: [],
      };
      expect(vi.mocked(host.addStructuredSystemMessage).mock.calls).toEqual(expectedMessages[command]);
    },
  );

  it("routes compact through the shared thread action port before a client is connected", async () => {
    const host = createHost({ connectionAvailable: () => false });
    host.sessionActor.send(resumedThreadFixture(thread("thread", "Thread")));

    await executePanelSlashCommand(host, "compact", "");

    expect(host.threadCommands.compactThread).toHaveBeenCalledWith("thread");
  });

  it("rejects directly typed goal and side-chat commands in a side chat", async () => {
    const openSideChat = vi.fn();
    const host = createHost({ openSideChat });
    openSideChatFixture(host.sessionActor, "side");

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
    const host = createHost();
    host.sessionActor.send(resumedThreadFixture({ ...thread("current"), provenance }));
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
    const host = createHost();
    openSideChatFixture(host.sessionActor, "side");

    await executePanelSlashCommand(host, "compact", "");

    expect(host.threadCommands.compactThread).toHaveBeenCalledWith("side");
  });

  it("does not publish async slash output after its initiating target becomes stale", async () => {
    const details = deferred<[]>();
    const toolInventoryDetails = vi.fn(() => details.promise);
    const host = createHost({ toolInventoryDetails });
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
    const host = createHost({ listedThreads: () => [active, other] });
    host.sessionActor.send(resumedThreadFixture(active));
    const inputSnapshot = { ...emptyComposerInputSnapshot(), sourcePath: "snapshot.md" };
    const prepared: PreparedInput = {
      text: "Summarize",
      input: [
        { type: "text", text: "Summarize" },
        { type: "additionalContext", key: "codex_panel_referenced_thread", kind: "untrusted", value: "Other conversation" },
      ],
    };
    vi.mocked(host.referThread).mockResolvedValue(prepared);

    const result = await executePanelSlashCommand(host, "refer", "Alpha Summarize", inputSnapshot);

    expect(host.referThread).toHaveBeenCalledExactlyOnceWith(other, "Summarize", inputSnapshot);
    expect(result).toEqual({ sendInput: prepared });
  });
});
