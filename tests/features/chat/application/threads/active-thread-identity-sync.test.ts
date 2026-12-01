import { describe, expect, it, vi } from "vitest";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { createActiveThreadIdentitySync } from "../../../../../src/features/chat/application/threads/active-thread-identity-sync";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { resumedThreadFixture } from "../../support/activation-event";

function createIdentitySyncHarness() {
  const sessionActor = createChatSessionActor();
  const host = {
    sessionActor,
    invalidateThreadWork: vi.fn(),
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
    expect(host.notifyActiveThreadIdentityChanged).toHaveBeenCalledOnce();
  });

  it("ignores unavailable and rename notifications for unrelated threads", () => {
    const { sync, host, sessionActor } = createIdentitySyncHarness();
    activateThread(sessionActor, "active", "Original");

    sync.applyThreadUnavailableToActiveIdentity("other");
    sync.applyThreadRenameToActiveIdentity("other", "New");

    expect(sessionActor.getSnapshot().context.panel).toMatchObject({ thread: { id: "active", name: "Original" } });
    expect(host.invalidateThreadWork).not.toHaveBeenCalled();
    expect(host.notifyActiveThreadIdentityChanged).not.toHaveBeenCalled();
  });
});

function activateThread(sessionActor: ReturnType<typeof createChatSessionActor>, id = "thread", name: string | null = null): void {
  sessionActor.send(resumedThreadFixture(panelThreadFixture({ id, name })));
}
