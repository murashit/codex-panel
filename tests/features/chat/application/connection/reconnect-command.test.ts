import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import {
  type ChatReconnectCommandHost,
  createReconnectPanelCommand,
} from "../../../../../src/features/chat/application/connection/reconnect-command";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { ActiveThreadResumedAction } from "../../../../../src/features/chat/application/state/events";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { resumedThreadFixture } from "../../support/activation-event";

function createHost(overrides: Partial<ChatReconnectCommandHost> = {}) {
  const sessionActor = createChatSessionActor();
  sessionActor.send({ type: "ui.panel-set", panel: "history" });
  resumeActiveThread(sessionActor);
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
    resumeThread: vi.fn(async (threadId: string) => {
      resumeActiveThread(sessionActor, { thread: threadFixture({ id: threadId }) });
      return {
        hydrate: vi.fn().mockResolvedValue(true),
      };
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
    expect(host.resumeThread).toHaveBeenCalledWith("thread");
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
    resumeActiveThread(sessionActor, { thread, lifetime: { kind: "persistent" } });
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
    expect(host.resumeThread).toHaveBeenCalledWith(thread.id);
    expect(activeThreadId(sessionActor.getSnapshot())).toBe(thread.id);
  });

  it("does not resume an ephemeral thread after an unexpected exit", async () => {
    const { host, sessionActor, reconnect } = createHost();
    const beforeTargetReset = vi.fn();
    resumeSideThread(sessionActor);

    await reconnect({ beforeTargetReset });

    expect(host.resumeThread).not.toHaveBeenCalled();
    expect(beforeTargetReset).toHaveBeenCalledOnce();
    expect(sessionActor.getSnapshot().matches("empty")).toBe(true);
  });

  it("reports resume failures after reconnecting", async () => {
    const { host, reconnect } = createHost({
      resumeThread: vi.fn().mockRejectedValue(new Error("resume failed")),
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
    expect(host.resumeThread).toHaveBeenCalledOnce();

    await expect(reconnect()).resolves.toBe(true);
    expect(host.resetConnectionScope).toHaveBeenCalledTimes(2);
    expect(host.ensureConnected).toHaveBeenCalledTimes(2);
    expect(host.resumeThread).toHaveBeenCalledTimes(2);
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
    expect(host.resumeThread).not.toHaveBeenCalled();
  });
});

function resumeActiveThread(
  sessionActor: ReturnType<typeof createChatSessionActor>,
  options: { thread?: Thread; lifetime?: ActiveThreadResumedAction["lifetime"] } = {},
): void {
  sessionActor.send(
    resumedThreadFixture(options.thread ?? threadFixture(), { ...(options.lifetime ? { lifetime: options.lifetime } : {}) }),
  );
}

function resumeSideThread(sessionActor: ReturnType<typeof createChatSessionActor>): void {
  resumeActiveThread(sessionActor, {
    thread: threadFixture({ id: "side-thread", preview: "Side chat" }),
    lifetime: { kind: "ephemeral", mode: "side-chat", sourceThreadId: "source", sourceThreadTitle: "Source" },
  });
}

function threadFixture(overrides: Partial<Thread> = {}): Thread {
  return panelThreadFixture({
    id: "thread",
    ...overrides,
  });
}
