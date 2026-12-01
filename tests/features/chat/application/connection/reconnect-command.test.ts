import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import {
  type ChatReconnectCommandHost,
  createReconnectPanelCommand,
} from "../../../../../src/features/chat/application/connection/reconnect-command";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { createThreadActivationFixture } from "../../support/activation";
import { openSideChatFixture, resumedThreadFixture } from "../../support/activation-event";

function createHost(overrides: Partial<ChatReconnectCommandHost> = {}) {
  const sessionActor = overrides.sessionActor ?? createChatSessionActor();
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
    activateThread: vi.fn(async (threadId: string) => {
      sessionActor.send(resumedThreadFixture(threadFixture({ id: threadId })));
      return true;
    }),
    addSystemMessage: vi.fn(),
    ...overrides,
  };
  return { host, sessionActor, reconnect: createReconnectPanelCommand(host) };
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
    expect(host.activateThread).toHaveBeenCalledWith("thread");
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
    const { host, sessionActor, reconnect } = createHost();
    sessionActor.send(resumedThreadFixture(thread));
    sessionActor.send({ type: "connection.scoped-cleared" });
    expect(sessionActor.getSnapshot().matches("awaiting-resume")).toBe(true);
    expect(sessionActor.getSnapshot().context.panel).toEqual({
      threadId: thread.id,
      fallbackTitle: thread.name,
      provenance: thread.provenance,
    });

    const beforeTargetReset = vi.fn();
    await expect(reconnect({ beforeTargetReset })).resolves.toBe(true);

    expect(beforeTargetReset).not.toHaveBeenCalled();
    expect(host.activateThread).toHaveBeenCalledWith(thread.id);
    expect(activeThreadId(sessionActor.getSnapshot())).toBe(thread.id);
  });

  it("reuses the restored thread when focus finishes opening it during reconnect", async () => {
    const fixture = createThreadActivationFixture();
    const { reconnect } = createHost({
      sessionActor: fixture.sessionActor,
      ensureConnected: async () => {
        await fixture.commands.activate();
      },
      activateThread: (threadId) => fixture.commands.activate(threadId),
    });
    await expect(reconnect()).resolves.toBe(true);
    expect(fixture.resumeThread).toHaveBeenCalledOnce();
    expect(fixture.readHistoryPage).toHaveBeenCalledOnce();
  });

  it("does not resume an ephemeral thread after an unexpected exit", async () => {
    const { host, sessionActor, reconnect } = createHost();
    const beforeTargetReset = vi.fn();
    openSideChatFixture(sessionActor, "side-thread");

    await reconnect({ beforeTargetReset });

    expect(host.activateThread).not.toHaveBeenCalled();
    expect(beforeTargetReset).toHaveBeenCalledOnce();
    expect(sessionActor.getSnapshot().matches("empty")).toBe(true);
  });

  it("reports resume failures after reconnecting", async () => {
    const { host, reconnect } = createHost({
      activateThread: vi.fn().mockRejectedValue(new Error("resume failed")),
    });

    await reconnect();

    expect(host.addSystemMessage).toHaveBeenCalledWith("resume failed");
  });

  it("coalesces overlapping manual reconnect requests", async () => {
    const connecting = deferred<void>();
    const { host, reconnect } = createHost({
      ensureConnected: vi.fn(() => connecting.promise),
    });

    const first = reconnect();
    const second = reconnect();

    await vi.waitFor(() => expect(host.ensureConnected).toHaveBeenCalledOnce());
    expect(host.resetConnectionScope).toHaveBeenCalledOnce();

    connecting.resolve();
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(host.activateThread).toHaveBeenCalledOnce();

    await expect(reconnect()).resolves.toBe(true);
    expect(host.resetConnectionScope).toHaveBeenCalledTimes(2);
    expect(host.ensureConnected).toHaveBeenCalledTimes(2);
    expect(host.activateThread).toHaveBeenCalledTimes(2);
  });

  it("does not resume the old target after navigation while reconnecting", async () => {
    const connecting = deferred<void>();
    const { host, sessionActor, reconnect } = createHost({
      ensureConnected: vi.fn(() => connecting.promise),
    });

    const operation = reconnect();
    await vi.waitFor(() => expect(host.ensureConnected).toHaveBeenCalledOnce());
    sessionActor.send({ type: "active-thread.cleared" });
    connecting.resolve();

    await expect(operation).resolves.toBe(false);
    expect(host.activateThread).not.toHaveBeenCalled();
  });
});

function threadFixture(overrides: Partial<Thread> = {}): Thread {
  return panelThreadFixture({
    id: "thread",
    ...overrides,
  });
}
