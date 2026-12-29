import { pendingInputs } from "../../support/state";
import { describe, expect, it } from "vitest";
import type { ThreadReadStateUpdateParams } from "../../../../../src/generated/app-server/v2/ThreadReadStateUpdateParams";
import { deferred } from "../../../../support/async";
import { fixture, flush, receipt } from "./thread-read-state.fixture";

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
    expect(pendingInputs(f.sessionActor.getSnapshot()).map((pending) => pending.requestId)).toEqual([1]);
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

  async function conflict() {
    const f = await fixture();
    const refresh = deferred<unknown>();
    f.notify("seen");
    f.request
      .mockRejectedValueOnce(new Error("Revision conflict"))
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValue({ readState: receipt("done", false) });
    f.setForeground();
    await flush();
    const revisions = () =>
      f.request.mock.calls.flatMap(([method, params]) =>
        method === "thread/readState/update" ? [(params as ThreadReadStateUpdateParams).expectedRevision] : [],
      );
    return { ...f, refresh, revisions };
  }

  it.each([
    ["new receipt during refresh", "latest"],
    ["new receipt after refresh", "latest"],
    ["new receipt after failed refresh", "latest"],
    ["replayed receipt", "refreshed"],
    ["reconnect", "replacement"],
  ])("requires a fresh visit after a conflict with %s", async (event, expected) => {
    const f = await conflict();
    if (event === "new receipt during refresh") f.notify("latest");
    if (event === "replayed receipt") f.notify("seen");
    if (event === "reconnect") {
      f.setClient(null);
      f.request.mockResolvedValueOnce({ readState: receipt("replacement") });
      f.setClient(f.client);
    }
    if (event === "new receipt after failed refresh") f.refresh.reject(new Error("Failed to refresh"));
    else f.refresh.resolve({ readState: receipt("refreshed") });
    await flush();
    if (event === "new receipt after refresh" || event === "new receipt after failed refresh") f.notify("latest");
    await flush();
    expect(f.revisions()).toEqual(["seen"]);
    expect(f.sessionActor.getSnapshot().context.threadReadReceipt).toEqual({ revision: expected, unread: true });
    f.owner.activate();
    await flush();
    expect(f.revisions()).toEqual(["seen", expected]);
  });

  it("waits for the refreshed revision when a visit precedes a replay", async () => {
    const f = await conflict();
    f.owner.activate();
    f.notify("seen");
    expect(f.revisions()).toEqual(["seen"]);
    f.refresh.resolve({ readState: receipt("refreshed") });
    await flush();
    expect(f.revisions()).toEqual(["seen", "refreshed"]);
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
