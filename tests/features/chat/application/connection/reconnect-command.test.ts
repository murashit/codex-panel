import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import {
  type ChatReconnectCommandHost,
  createReconnectPanelCommand,
} from "../../../../../src/features/chat/application/connection/reconnect-command";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { createThreadActivationFixture } from "../../support/activation";
import { openSideChatFixture, resumedThreadFixture } from "../../support/activation-event";
import { userDialogueFixture } from "../../support/dialogue";
import { sessionStreamItems } from "../../support/thread-stream";
import { transcriptFromItems } from "../../support/transcript";

function createHost() {
  const activation = createThreadActivationFixture();
  const { sessionActor } = activation;
  sessionActor.send({ type: "ui.panel-set", panel: "history" });
  sessionActor.send(resumedThreadFixture(threadFixture()));
  sessionActor.send({
    type: "request.user-input-queued",
    input: {
      requestId: 7,
      autoResolutionAtMs: null,
      params: {
        turnId: "turn",
        isBlocking: true,
        questions: [],
      },
    },
  });
  const host: ChatReconnectCommandHost = {
    sessionActor,
    resetConnectionScope: vi.fn(),
    setStatus: vi.fn(),
    ensureConnected: vi.fn().mockResolvedValue(undefined),
    isConnected: vi.fn(() => true),
    activateThread: (threadId) => activation.commands.activate(threadId),
    addSystemMessage: activation.host.addSystemMessage,
  };
  return { ...activation, host, reconnect: createReconnectPanelCommand(host) };
}

describe("createReconnectPanelCommand", () => {
  it("resets local connection work before reconnecting without owning shared thread projections", async () => {
    const { host, sessionActor, reconnect } = createHost();

    await expect(reconnect()).resolves.toBe(true);

    expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBeNull();
    expect(host.resetConnectionScope).toHaveBeenCalledOnce();
    expect(host.setStatus).toHaveBeenCalledWith("Reconnecting...", { kind: "connecting" });
    expect(sessionActor.getSnapshot().context.requests.pendingUserInputs).toEqual([]);
    expect(host.ensureConnected).toHaveBeenCalledOnce();
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("thread");
  });

  it.each([
    {
      label: "persistent",
      thread: panelThreadFixture({
        id: "persistent-thread",
        preview: "Persistent preview",
        name: "Persistent title",
        provenance: { kind: "interactive" },
      }),
    },
    {
      label: "subagent",
      thread: panelThreadFixture({
        id: "subagent-thread",
        preview: "Subagent preview",
        name: "Subagent title",
        provenance: {
          kind: "subagent",
          parentThreadId: "parent-thread",
        },
      }),
    },
  ] as const)("resumes the same $label thread after an unexpected exit", async ({ thread }) => {
    const { sessionActor, reconnect } = createHost();
    const transcript = [userDialogueFixture("prompt", "Keep this conversation visible")];
    sessionActor.send(resumedThreadFixture(thread, { history: transcriptFromItems(transcript) }));
    sessionActor.send({ type: "connection.scoped-cleared" });
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual(transcript);
    expect(sessionActor.getSnapshot().matches({ display: "awaiting-resume" })).toBe(true);
    expect(sessionActor.getSnapshot().context.panel).toEqual({
      threadId: thread.id,
      fallbackTitle: thread.name,
      provenance: thread.provenance,
    });

    const beforeTargetReset = vi.fn();
    await expect(reconnect({ beforeTargetReset })).resolves.toBe(true);

    expect(beforeTargetReset).not.toHaveBeenCalled();
    expect(activeThreadId(sessionActor.getSnapshot())).toBe(thread.id);
  });

  it("reuses the restored thread when focus finishes opening it during reconnect", async () => {
    const { host, commands, reconnect, resumeThread, readHistoryPage } = createHost();
    vi.mocked(host.ensureConnected).mockImplementation(async () => {
      await commands.activate();
    });
    await expect(reconnect()).resolves.toBe(true);
    expect(resumeThread).toHaveBeenCalledOnce();
    expect(readHistoryPage).toHaveBeenCalledOnce();
  });

  it.each(["manual", "after exit"])("discards the side-chat transcript on disconnect and keeps reconnect (%s) empty", async (mode) => {
    const { resumeThread, sessionActor, reconnect } = createHost();
    const beforeTargetReset = vi.fn();
    const transcript = [userDialogueFixture("prompt", "Temporary message")];
    openSideChatFixture(sessionActor, "side-thread", transcript);
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual(transcript);
    if (mode === "after exit") sessionActor.send({ type: "connection.scoped-cleared" });
    expect(sessionActor.getSnapshot().matches({ display: "empty" })).toBe(mode === "after exit");
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual(mode === "after exit" ? [] : transcript);

    await reconnect({ beforeTargetReset });

    expect(resumeThread).not.toHaveBeenCalled();
    expect(beforeTargetReset).toHaveBeenCalledTimes(mode === "manual" ? 1 : 0);
    expect(sessionActor.getSnapshot().matches({ display: "empty" })).toBe(true);
    expect(sessionStreamItems(sessionActor.getSnapshot())).toEqual([]);
  });

  it("reports resume failures after reconnecting", async () => {
    const { sessionActor, resumeThread, reconnect } = createHost();
    resumeThread.mockRejectedValueOnce(new Error("resume failed"));

    await expect(reconnect()).resolves.toBe(false);
    expect(sessionStreamItems(sessionActor.getSnapshot())).toContainEqual(expect.objectContaining({ text: "resume failed" }));

    await expect(reconnect()).resolves.toBe(true);
    expect(activeThreadId(sessionActor.getSnapshot())).toBe("thread");
  });

  it("coalesces overlapping manual reconnect requests", async () => {
    const connecting = deferred<void>();
    const { host, resumeThread, reconnect } = createHost();
    vi.mocked(host.ensureConnected).mockImplementation(() => connecting.promise);

    const first = reconnect();
    const second = reconnect();

    await vi.waitFor(() => expect(host.ensureConnected).toHaveBeenCalledOnce());
    expect(host.resetConnectionScope).toHaveBeenCalledOnce();

    connecting.resolve();
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(resumeThread).toHaveBeenCalledOnce();

    await expect(reconnect()).resolves.toBe(true);
    expect(host.resetConnectionScope).toHaveBeenCalledTimes(2);
    expect(host.ensureConnected).toHaveBeenCalledTimes(2);
    expect(resumeThread).toHaveBeenCalledTimes(2);
  });

  it("does not resume the old target after navigation while reconnecting", async () => {
    const connecting = deferred<void>();
    const { host, sessionActor, resumeThread, reconnect } = createHost();
    vi.mocked(host.ensureConnected).mockImplementation(() => connecting.promise);

    const operation = reconnect();
    await vi.waitFor(() => expect(host.ensureConnected).toHaveBeenCalledOnce());
    sessionActor.send({ type: "active-thread.cleared" });
    connecting.resolve();

    await expect(operation).resolves.toBe(false);
    expect(resumeThread).not.toHaveBeenCalled();
  });
});

function threadFixture(overrides: Partial<Thread> = {}): Thread {
  return panelThreadFixture({
    id: "thread",
    ...overrides,
  });
}
