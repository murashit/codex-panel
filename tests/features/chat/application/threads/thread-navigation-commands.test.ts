import { describe, expect, it, vi } from "vitest";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { createActiveThreadIdentitySync } from "../../../../../src/features/chat/application/threads/active-thread-identity-sync";
import { sideChatDraft } from "../../../../../src/features/chat/application/threads/fork-draft";
import {
  createThreadNavigationCommands,
  type ThreadNavigationCommandsHost,
} from "../../../../../src/features/chat/application/threads/thread-navigation-commands";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { applyPersistentForkFixture, resumeSession } from "../../support/activation-event";

function createActionsHarness() {
  const sessionActor = createChatSessionActor();
  const host: ThreadNavigationCommandsHost = {
    sessionActor,
    identity: createActiveThreadIdentitySync({ sessionActor, notifyActiveThreadIdentityChanged: vi.fn() }),
    closeForThreadSelection: vi.fn(),
    openThreadFromPanel: vi.fn().mockResolvedValue(undefined),
    addSystemMessage: vi.fn(),
    focusComposer: vi.fn(),
  };
  return { commands: createThreadNavigationCommands(host), host, sessionActor };
}

describe("ThreadNavigationCommands", () => {
  it("opens a blank composer from active thread history", async () => {
    const { commands, host, sessionActor } = createActionsHarness();
    resumeSession(sessionActor, "active");
    sessionActor.send({ type: "ui.panel-set", panel: "history" });

    await commands.startNewThread();

    expect(sessionActor.getSnapshot().matches({ display: "empty" })).toBe(true);
    expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBeNull();
    expect(sessionActor.getSnapshot().context.connection.statusText).toBe("New chat.");
    expect(host.focusComposer).toHaveBeenCalledOnce();
  });

  it("ignores blank chat navigation while a turn is running", async () => {
    const { commands, host, sessionActor } = createActionsHarness();
    resumeSession(sessionActor, "active");
    sessionActor.send({ type: "ui.panel-set", panel: "history" });
    sessionActor.send({ type: "turn.started", threadId: "active", turnId: "turn" });

    await commands.startNewThread();

    expect(activeThreadId(sessionActor.getSnapshot())).toBe("active");
    expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBe("history");
    expect(host.focusComposer).not.toHaveBeenCalled();
  });

  it("allows switching away from a running subagent through workspace coordination", async () => {
    const { commands, host, sessionActor } = createActionsHarness();
    resumeSession(sessionActor, panelThreadFixture({ id: "child", provenance: { kind: "subagent", parentThreadId: "parent" } }));
    sessionActor.send({ type: "turn.started", threadId: "child", turnId: "turn" });

    await commands.selectThread("other");

    expect(host.openThreadFromPanel).toHaveBeenCalledWith("other", true);
  });

  it("blocks switching away while a turn is running", async () => {
    const { commands, host, sessionActor } = createActionsHarness();
    resumeSession(sessionActor, "active");
    sessionActor.send({ type: "turn.started", threadId: "active", turnId: "turn" });

    await commands.selectThread("other");

    expect(host.addSystemMessage).toHaveBeenCalledWith("Finish or interrupt the current turn before switching threads.");
    expect(host.closeForThreadSelection).not.toHaveBeenCalled();
    expect(host.openThreadFromPanel).not.toHaveBeenCalled();
  });

  it("closes the toolbar panel before selecting from the toolbar", async () => {
    const { commands, host, sessionActor } = createActionsHarness();
    sessionActor.send({ type: "ui.panel-set", panel: "history" });

    vi.mocked(host.openThreadFromPanel).mockImplementation(async () => {
      expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBeNull();
      expect(host.closeForThreadSelection).toHaveBeenCalledOnce();
    });

    await commands.selectThreadFromToolbar("thread");

    expect(host.openThreadFromPanel).toHaveBeenCalledWith("thread", true);
  });

  it.each(["turn", "persistent", "side-chat"] as const)("routes toolbar selection away from a busy origin (%s)", async (busy) => {
    const { commands, host, sessionActor } = createActionsHarness();
    if (busy === "turn") {
      resumeSession(sessionActor, "active");
      sessionActor.send({ type: "turn.started", threadId: "active", turnId: "turn" });
    } else {
      if (busy === "side-chat") sessionActor.send({ type: "panel.fork-draft-applied", preparation: sideChatDraft("source", "Source") });
      else applyPersistentForkFixture(sessionActor);
      sessionActor.send({ type: "creation.requested", revision: sessionActor.getSnapshot().context.panelTargetRevision });
    }
    sessionActor.send({ type: "ui.panel-set", panel: "history" });

    await commands.selectThreadFromToolbar("other");

    expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBeNull();
    expect(host.addSystemMessage).not.toHaveBeenCalled();
    expect(host.closeForThreadSelection).toHaveBeenCalledOnce();
    expect(host.openThreadFromPanel).toHaveBeenCalledWith("other", busy === "side-chat");
  });
});
