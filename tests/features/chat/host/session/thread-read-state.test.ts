import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AppServerClient } from "../../../../../src/app-server/connection/client";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { createSessionThreadReadState } from "../../../../../src/features/chat/host/session/thread-read-state";
import { deferred } from "../../../../support/async";
import { sessionFixture } from "../../support/state";

function flush(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function receipt(revision: string, unread = true) {
  return { revision, firstUnread: unread ? { type: "turn" as const, turnId: "turn" } : null };
}

async function fixture() {
  const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
  const request = vi.fn().mockResolvedValue({ readState: null });
  const client = { request } as unknown as AppServerClient;
  let currentClient: AppServerClient | null = client;
  let foreground = false;
  const owner = createSessionThreadReadState({ sessionActor, currentClient: () => currentClient, isForeground: () => foreground });
  onTestFinished(owner.dispose);
  await flush();
  return {
    sessionActor,
    request,
    client,
    owner,
    setForeground: () => {
      foreground = true;
      owner.activate();
    },
    setClient: (next: AppServerClient | null) => {
      currentClient = next;
      sessionActor.send({ type: "connection.status-set", statusText: next ? "connected" : "disconnected" });
    },
    notify: (revision: string, unread = true) => owner.receive({ threadId: "thread", readState: receipt(revision, unread) }),
  };
}

describe("session thread read state", () => {
  it("acknowledges incoming foreground receipts without resolving pending input", async () => {
    const f = await fixture();
    f.setForeground();
    f.sessionActor.send({
      type: "request.user-input-queued",
      input: {
        requestId: 1,
        params: { turnId: "turn", questions: [], isBlocking: true },
        autoResolutionAtMs: null,
      },
    });
    const requests = f.sessionActor.getSnapshot().context.requests;
    f.request.mockResolvedValue({ readState: receipt("read", false) });
    f.owner.receive({ threadId: "other-thread", readState: receipt("foreign-revision") });
    expect(f.sessionActor.getSnapshot().context.threadReadReceipt).toBeNull();
    expect(f.request).not.toHaveBeenCalledWith("thread/readState/update", expect.anything());
    f.notify("new");
    expect(f.sessionActor.getSnapshot().context.threadReadReceipt).toEqual({ revision: "new", unread: true });
    await flush();
    expect(f.sessionActor.getSnapshot().context.threadReadReceipt).toEqual({ revision: "read", unread: false });
    expect(f.request).toHaveBeenLastCalledWith(
      "thread/readState/update",
      expect.objectContaining({ threadId: "thread", expectedRevision: "new" }),
    );
    expect(f.sessionActor.getSnapshot().context.requests).toBe(requests);
  });

  it("does not overwrite notifications with a late metadata read or acknowledgement", async () => {
    const f = await fixture();
    const refresh = deferred<unknown>();
    f.setClient(null);
    f.request.mockReturnValueOnce(refresh.promise);
    f.setClient(f.client);
    f.notify("newer");
    refresh.resolve({ readState: receipt("old", false) });
    await flush();
    expect(f.sessionActor.getSnapshot().context.threadReadReceipt?.revision).toBe("newer");
    const ack = deferred<unknown>();
    f.request.mockReturnValueOnce(ack.promise);
    f.setForeground();
    f.owner.activate();
    expect(f.request).toHaveBeenCalledTimes(3);
    f.notify("newest", false);
    ack.resolve({ readState: receipt("old-ack", false) });
    await flush();
    expect(f.sessionActor.getSnapshot().context.threadReadReceipt?.revision).toBe("newest");
  });

  it.each(["r1", "r2"])("refreshes after an ACK failure without automatically retrying unread revision %s", async (revision) => {
    const f = await fixture();
    f.notify("r1");
    f.request.mockRejectedValueOnce(new Error("read state changed")).mockResolvedValue({ readState: receipt(revision) });
    f.setForeground();
    await flush();
    expect(f.request.mock.calls.map(([method]) => method)).toEqual(["thread/read", "thread/readState/update", "thread/read"]);
    expect(f.sessionActor.getSnapshot().context.threadReadReceipt).toEqual({ revision, unread: true });
    f.request.mockResolvedValue({ readState: receipt("r3", false) });
    f.owner.activate();
    await flush();
    expect(f.request).toHaveBeenNthCalledWith(4, "thread/readState/update", expect.objectContaining({ expectedRevision: revision }));
  });

  it.each(["loaded", "failed"])("waits for reconnect metadata before acknowledging on activation (read %s)", async (result) => {
    const f = await fixture();
    f.notify("cached");
    f.setClient(null);
    const read = deferred<unknown>();
    f.request.mockReturnValueOnce(read.promise).mockResolvedValue({ readState: receipt("acknowledged", false) });
    f.setClient(f.client);
    f.setForeground();
    expect(f.request).not.toHaveBeenCalledWith("thread/readState/update", expect.anything());
    if (result === "loaded") read.resolve({ readState: receipt("fresh") });
    else read.reject(new Error("Metadata unavailable"));
    await flush();
    expect(f.request).toHaveBeenLastCalledWith(
      "thread/readState/update",
      expect.objectContaining({ expectedRevision: result === "loaded" ? "fresh" : "cached" }),
    );
  });

  it("refreshes on reconnect and rejects responses from a retired connection scope", async () => {
    const f = await fixture();
    f.notify("r1");
    const old = deferred<unknown>();
    f.request.mockReturnValueOnce(old.promise);
    f.setForeground();
    f.setClient(null);
    f.request.mockResolvedValue({ readState: receipt("r2") });
    f.setClient(f.client);
    await flush();
    expect(f.request).toHaveBeenLastCalledWith("thread/readState/update", expect.objectContaining({ expectedRevision: "r2" }));
    old.resolve({ readState: receipt("old", false) });
    await flush();
    expect(f.sessionActor.getSnapshot().context.threadReadReceipt?.revision).toBe("r2");
  });

  it.each(["target", "dispose"] as const)("ignores delayed responses after %s changes", async (change) => {
    const f = await fixture();
    f.notify("r1");
    const ack = deferred<unknown>();
    f.request.mockReturnValueOnce(ack.promise);
    f.setForeground();
    if (change === "target") f.sessionActor.send({ type: "active-thread.cleared" });
    else f.owner.dispose();
    ack.resolve({ readState: receipt("late", false) });
    await flush();
    expect(f.sessionActor.getSnapshot().context.threadReadReceipt?.revision).not.toBe("late");
  });
});
