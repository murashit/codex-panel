import { describe, expect, it, vi } from "vitest";
import { type ChatSessionActor, createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { ActiveThreadIdentitySync } from "../../../../../src/features/chat/application/threads/active-thread-identity-sync";
import { sideChatDraft } from "../../../../../src/features/chat/application/threads/fork-draft";
import {
  createThreadNavigationCommands,
  type ThreadNavigationCommandsHost,
} from "../../../../../src/features/chat/application/threads/thread-navigation-commands";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { resumedThreadFixture } from "../../support/activation-event";

function resumeThreadState(sessionActor: ChatSessionActor, threadId: string, subagent = false): void {
  sessionActor.send(
    resumedThreadFixture(
      panelThreadFixture({
        id: threadId,
        provenance: subagent
          ? {
              kind: "subagent",
              parentThreadId: "parent",
            }
          : { kind: "interactive" },
      }),
    ),
  );
}

function createActionsHarness(overrides: Partial<ThreadNavigationCommandsHost> = {}) {
  const sessionActor = createChatSessionActor();
  const host: ThreadNavigationCommandsHost = {
    sessionActor,
    identity: {
      clearActiveThreadIdentity: vi.fn(),
    } as unknown as ActiveThreadIdentitySync,
    closeForThreadSelection: vi.fn(),
    openThreadFromPanel: vi.fn().mockResolvedValue(undefined),
    addSystemMessage: vi.fn(),
    focusComposer: vi.fn(),
    ...overrides,
  };
  return { commands: createThreadNavigationCommands(host), host, sessionActor };
}

describe("ThreadNavigationCommands", () => {
  it("starts a blank chat by clearing active thread identity", async () => {
    const { commands, host, sessionActor } = createActionsHarness();
    sessionActor.send({ type: "ui.panel-set", panel: "history" });

    await commands.startNewThread();

    expect(host.identity.clearActiveThreadIdentity).toHaveBeenCalledOnce();
    expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBeNull();
    expect(sessionActor.getSnapshot().context.connection.statusText).toBe("New chat.");
    expect(host.focusComposer).toHaveBeenCalledOnce();
  });

  it("ignores blank chat navigation while a turn is running", async () => {
    const { commands, host, sessionActor } = createActionsHarness();
    resumeThreadState(sessionActor, "active");
    sessionActor.send({ type: "ui.panel-set", panel: "history" });
    sessionActor.send({ type: "turn.started", threadId: "active", turnId: "turn" });

    await commands.startNewThread();

    expect(host.identity.clearActiveThreadIdentity).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBe("history");
    expect(host.focusComposer).not.toHaveBeenCalled();
  });

  it("allows switching away from a running subagent through workspace coordination", async () => {
    const { commands, host, sessionActor } = createActionsHarness();
    resumeThreadState(sessionActor, "child", true);
    sessionActor.send({ type: "turn.started", threadId: "child", turnId: "turn" });

    await commands.selectThread("other");

    expect(host.openThreadFromPanel).toHaveBeenCalledWith("other", true);
  });

  it("blocks switching away while a turn is running", async () => {
    const { commands, host, sessionActor } = createActionsHarness();
    resumeThreadState(sessionActor, "active");
    sessionActor.send({ type: "turn.started", threadId: "active", turnId: "turn" });

    await commands.selectThread("other");

    expect(host.addSystemMessage).toHaveBeenCalledWith("Finish or interrupt the current turn before switching threads.");
    expect(host.closeForThreadSelection).not.toHaveBeenCalled();
    expect(host.openThreadFromPanel).not.toHaveBeenCalled();
  });

  it("closes the toolbar panel before selecting from the toolbar", async () => {
    const { commands, host, sessionActor } = createActionsHarness();
    sessionActor.send({ type: "ui.panel-set", panel: "history" });

    await commands.selectThreadFromToolbar("thread");

    expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBeNull();
    expect(host.closeForThreadSelection).toHaveBeenCalledOnce();
    expect(host.openThreadFromPanel).toHaveBeenCalledWith("thread", true);
  });

  it.each(["turn", "persistent", "side-chat"] as const)("routes toolbar selection away from a busy origin (%s)", async (busy) => {
    const { commands, host, sessionActor } = createActionsHarness();
    if (busy === "turn") {
      resumeThreadState(sessionActor, "active");
      sessionActor.send({ type: "turn.started", threadId: "active", turnId: "turn" });
    } else {
      const preparation = sideChatDraft("source", "Source");
      sessionActor.send({
        type: "panel.fork-draft-applied",
        preparation:
          busy === "side-chat"
            ? preparation
            : {
                ...preparation,
                draft: { kind: "persistent", sourceThreadId: "source", boundary: { kind: "through-turn", turnId: "turn" } },
              },
      });
      sessionActor.send({
        type: "panel.creation-started",
        revision: sessionActor.getSnapshot().context.panelTargetRevision,
      });
    }
    sessionActor.send({ type: "ui.panel-set", panel: "history" });

    await commands.selectThreadFromToolbar("other");

    expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBeNull();
    expect(host.addSystemMessage).not.toHaveBeenCalled();
    expect(host.closeForThreadSelection).toHaveBeenCalledOnce();
    expect(host.openThreadFromPanel).toHaveBeenCalledWith("other", busy === "side-chat");
  });
});
