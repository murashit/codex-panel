import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { createActiveThreadIdentitySync } from "../../../../../src/features/chat/application/threads/active-thread-identity-sync";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { resumedThreadFixture } from "../../support/activation-event";

function thread(id: string, name: string | null = null): Thread {
  return panelThreadFixture({
    id,
    createdAt: 0,
    updatedAt: 0,
    name,
  });
}

function createIdentitySyncHarness() {
  const sessionActor = createChatSessionActor();
  const host = {
    sessionActor,
    invalidateThreadWork: vi.fn(),
    resetThreadTurnPresence: vi.fn(),
    notifyActiveThreadIdentityChanged: vi.fn(),
  };
  return { sync: createActiveThreadIdentitySync(host), host, sessionActor };
}

describe("createActiveThreadIdentitySync", () => {
  it.each(["active", "awaiting-resume"] as const)("clears an %s thread identity as a complete archive transaction", (phase) => {
    const { sync, host, sessionActor } = createIdentitySyncHarness();
    if (phase === "active") activateThread(sessionActor);
    else sessionActor.send({ type: "panel.restored-thread-applied", threadId: "thread", fallbackTitle: "Restored" });

    sync.applyThreadUnavailableToActiveIdentity("thread");

    expect(activeThreadId(sessionActor.getSnapshot())).toBeNull();
    expect(sessionActor.getSnapshot().matches("empty")).toBe(true);
    expect(host.invalidateThreadWork).toHaveBeenCalledOnce();
    expect(host.resetThreadTurnPresence).toHaveBeenCalledWith(false);
    expect(host.notifyActiveThreadIdentityChanged).toHaveBeenCalledOnce();
  });

  it("ignores unavailable and rename notifications for unrelated threads", () => {
    const { sync, host, sessionActor } = createIdentitySyncHarness();
    activateThread(sessionActor, "active");

    sync.applyThreadUnavailableToActiveIdentity("other");
    sync.applyThreadRenameToActiveIdentity("other", "New");

    expect(activeThreadId(sessionActor.getSnapshot())).toBe("active");
    expect(host.invalidateThreadWork).not.toHaveBeenCalled();
    expect(host.resetThreadTurnPresence).not.toHaveBeenCalled();
    expect(host.notifyActiveThreadIdentityChanged).not.toHaveBeenCalled();
  });

  it.each(["active", "awaiting-resume"] as const)("routes %s thread renames through active identity refresh", (phase) => {
    const { sync, host, sessionActor } = createIdentitySyncHarness();
    if (phase === "active") activateThread(sessionActor, "thread", "Old");
    else sessionActor.send({ type: "panel.restored-thread-applied", threadId: "thread", fallbackTitle: "Old" });

    sync.applyThreadRenameToActiveIdentity("thread", "New");

    expect(sessionActor.getSnapshot().matches(phase)).toBe(true);
    const panelThread = sessionActor.getSnapshot().context.panel;
    const renamedActiveThread = expect.objectContaining({
      thread: expect.objectContaining({ id: "thread", name: "New" }),
    });
    expect(panelThread).toEqual(
      phase === "awaiting-resume" ? { threadId: "thread", fallbackTitle: "New", provenance: null } : renamedActiveThread,
    );
    expect(host.notifyActiveThreadIdentityChanged).toHaveBeenCalledOnce();
  });
});

function activateThread(sessionActor: ReturnType<typeof createChatSessionActor>, id = "thread", name: string | null = null): void {
  sessionActor.send(resumedThreadFixture(thread(id, name)));
}
