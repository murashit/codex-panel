import { setImmediate as nextTask } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import type { AppServerClient } from "../../../src/app-server/connection/client";
import { ThreadSubscriptions } from "../../../src/app-server/connection/thread-subscriptions";
import { deferred, waitForAsyncWork } from "../../support/async";

describe("shared presentation subscriptions", () => {
  it.each([true, false])("keeps a shared child attached for the passive panel (resumable panel first: %s)", async (resumableFirst) => {
    const request = vi.fn().mockResolvedValue({});
    const { subscriptions, required, secondPanel } = subscriptionFixture(request);
    const [resumable, passive] = resumableFirst ? [required, secondPanel] : [secondPanel, required];
    resumable.set("child", true);
    passive.set("child", false);
    subscriptions.reconcile();
    expect(request).toHaveBeenCalledExactlyOnceWith("thread/resume", { threadId: "child", excludeTurns: true });

    resumable.clear();
    subscriptions.reconcile();
    await nextTask();
    expect(request).toHaveBeenCalledOnce();

    passive.clear();
    subscriptions.reconcile();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith("thread/unsubscribe", { threadId: "child" }, { timeoutMs: 5000 });
  });

  it("resumes a passive child when a panel requests it during a failed release notification", async () => {
    const request = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({});
    const { subscriptions, required, failure } = subscriptionFixture(request);
    required.set("child", false);
    subscriptions.reconcile();
    failure.mockImplementationOnce(() => {
      required.set("child", true);
      subscriptions.reconcile();
    });
    required.clear();
    subscriptions.reconcile();
    await nextTask();
    expect(failure).toHaveBeenCalledExactlyOnceWith("Could not update thread subscription child: offline");
    expect(request.mock.calls).toEqual([
      ["thread/unsubscribe", { threadId: "child" }, { timeoutMs: 5000 }],
      ["thread/resume", { threadId: "child", excludeTurns: true }],
    ]);
  });

  it("waits for the same thread while unrelated activations, restores and releases proceed", async () => {
    const restored = deferred<unknown>();
    const request = vi.fn((_method: string, params: { threadId: string }) =>
      params.threadId === "A" ? restored.promise : Promise.resolve({}),
    );
    const fixture = subscriptionFixture(request);
    fixture.required.set("A", true);
    fixture.subscriptions.reconcile();
    const activateA = vi.fn(async () => undefined);
    const openingA = fixture.subscriptions.activate("A", activateA);
    fixture.required.set("child-B", true);
    fixture.subscriptions.record("unneeded", fixture.client);
    fixture.subscriptions.reconcile();
    const activateB = vi.fn(async () => undefined);
    await fixture.subscriptions.activate("B", activateB);
    expect(activateA).not.toHaveBeenCalled();
    expect(activateB).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith("thread/resume", { threadId: "child-B", excludeTurns: true });
    expect(request).toHaveBeenCalledWith("thread/unsubscribe", { threadId: "unneeded" }, expect.anything());
    restored.resolve({});
    await openingA;
    expect(activateA).toHaveBeenCalledOnce();
  });

  it("keeps a recorded thread until its last overlapping activation finishes", async () => {
    const request = vi.fn().mockResolvedValue({});
    const { subscriptions, client } = subscriptionFixture(request);
    subscriptions.record("shared", client);
    const first = deferred();
    const opening = subscriptions.activate("shared", () => first.promise);

    subscriptions.reconcile();
    expect(request).not.toHaveBeenCalled();
    await subscriptions.activate("shared", async () => undefined);
    expect(request).not.toHaveBeenCalled();

    first.resolve();
    await opening;
    expect(request).toHaveBeenCalledExactlyOnceWith("thread/unsubscribe", { threadId: "shared" }, { timeoutMs: 5000 });
  });

  it("protects a successful creation until the thread is no longer required", async () => {
    const { fixture, request, created, creating } = startCreationDuringChildRestore();
    fixture.required.set("created", true);
    created.resolve();
    await creating;
    expect(request).not.toHaveBeenCalledWith("thread/unsubscribe", { threadId: "created" }, expect.anything());
    fixture.required.delete("created");
    fixture.subscriptions.reconcile();
    await waitForAsyncWork(() => expect(request).toHaveBeenCalledWith("thread/unsubscribe", { threadId: "created" }, expect.anything()));
  });

  it("releases early attachments after failed creation", async () => {
    const { request, created, creating } = startCreationDuringChildRestore();
    created.reject(new Error("creation failed"));
    await expect(creating).rejects.toThrow("creation failed");
    await waitForAsyncWork(() => expect(request).toHaveBeenCalledWith("thread/unsubscribe", { threadId: "created" }, expect.anything()));
  });

  it("releases a recovered child again if its parent stops needing it during recovery", async () => {
    const released = deferred<unknown>();
    const resumed = deferred<unknown>();
    const request = vi.fn((method: string) => (method === "thread/resume" ? resumed.promise : released.promise));
    const fixture = subscriptionFixture(request);
    fixture.subscriptions.record("child", fixture.client);
    fixture.subscriptions.reconcile();
    fixture.required.set("child", true);
    fixture.subscriptions.reconcile();
    released.resolve({ status: "unsubscribed" });
    await waitForAsyncWork(() => expect(request).toHaveBeenCalledWith("thread/resume", { threadId: "child", excludeTurns: true }));
    fixture.required.clear();
    fixture.subscriptions.reconcile();
    resumed.resolve({});
    await waitForAsyncWork(() => expect(request.mock.calls.filter(([method]) => method === "thread/unsubscribe")).toHaveLength(2));
    expect(fixture.failure).not.toHaveBeenCalled();
  });

  it.each([false, true])("restores a released child's delivery and later releases it again (recovery fails: %s)", async (failRecovery) => {
    const request = vi.fn().mockResolvedValue({ status: "unsubscribed" });
    const fixture = subscriptionFixture(request);
    fixture.subscriptions.record("child", fixture.client);
    fixture.subscriptions.reconcile();
    await waitForAsyncWork(() => expect(request).toHaveBeenCalledOnce());
    fixture.required.set("child", true);
    if (failRecovery) request.mockRejectedValueOnce(new Error("connection unavailable"));
    fixture.subscriptions.reconcile();
    const recoveryError = expect.stringContaining("connection unavailable");
    await waitForAsyncWork(() => expect(fixture.failure.mock.calls).toEqual(failRecovery ? [[recoveryError]] : []));
    if (failRecovery) fixture.subscriptions.reconcile();
    await waitForAsyncWork(() => expect(request).toHaveBeenCalledTimes(failRecovery ? 3 : 2));
    expect(request.mock.calls.at(-1)).toEqual(["thread/resume", { threadId: "child", excludeTurns: true }]);
    fixture.required.clear();
    fixture.subscriptions.reconcile();
    await waitForAsyncWork(() => expect(request.mock.calls.filter(([method]) => method === "thread/unsubscribe")).toHaveLength(2));
  });

  it.each([true, false])("ignores old release completion after connection replacement (resumable=%s)", async (canResume) => {
    const released = deferred<unknown>();
    const oldRequest = vi.fn(() => released.promise);
    const fixture = subscriptionFixture(oldRequest);
    if (canResume) fixture.subscriptions.record("thread", fixture.client);
    else {
      fixture.required.set("thread", false);
      fixture.subscriptions.reconcile();
      fixture.required.clear();
    }
    fixture.subscriptions.reconcile();
    const staleOperation = vi.fn(async () => undefined);
    const staleActivation = fixture.subscriptions.activate("thread", staleOperation);
    fixture.subscriptions.reset();
    const nextRequest = vi.fn().mockResolvedValue({ status: "unsubscribed" });
    const nextClient = { request: nextRequest } as unknown as AppServerClient;
    fixture.replaceClient(nextClient);
    fixture.subscriptions.record("ignored-old-client", fixture.client);
    if (canResume) fixture.subscriptions.record("thread", nextClient);
    fixture.required.set("thread", canResume);
    fixture.subscriptions.reconcile();
    released.resolve({ status: "unsubscribed" });
    await expect(staleActivation).rejects.toThrow("Stale Codex app-server connection");
    expect(staleOperation).not.toHaveBeenCalled();
    await fixture.subscriptions.activate("thread", async () => undefined);
    fixture.required.clear();
    fixture.subscriptions.reconcile();
    await waitForAsyncWork(() => expect(nextRequest).toHaveBeenCalledOnce());
    expect(nextRequest).toHaveBeenCalledWith("thread/unsubscribe", { threadId: "thread" }, expect.anything());
    expect(oldRequest).toHaveBeenCalledOnce();
    expect(fixture.failure).not.toHaveBeenCalled();
  });
  it("keeps upstream release responsibility distinct from acknowledged acquisition", async () => {
    const request = vi.fn().mockResolvedValue({ status: "notSubscribed" });
    const fixture = subscriptionFixture(request);
    fixture.required.set("child", false);
    fixture.subscriptions.reconcile();
    fixture.subscriptions.reconcile();
    expect(request).not.toHaveBeenCalled();
    const unrelatedClient = {} as AppServerClient;
    fixture.subscriptions.record("child", unrelatedClient);
    fixture.required.set("child", true);
    fixture.subscriptions.reconcile();
    await waitForAsyncWork(() =>
      expect(request).toHaveBeenCalledExactlyOnceWith("thread/resume", { threadId: "child", excludeTurns: true }),
    );
    fixture.required.clear();
    fixture.subscriptions.reconcile();
    await waitForAsyncWork(() => expect(request).toHaveBeenCalledTimes(2));
    fixture.required.set("child", false);
    fixture.subscriptions.reconcile();
    fixture.subscriptions.reconcile();
    await fixture.subscriptions.activate("child", async () => undefined);
    fixture.required.clear();
    fixture.subscriptions.reconcile();
    await waitForAsyncWork(() => expect(request).toHaveBeenCalledTimes(3));
    expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/resume", "thread/unsubscribe", "thread/unsubscribe"]);
    expect(fixture.failure).not.toHaveBeenCalled();
  });
});

function subscriptionFixture(request: ReturnType<typeof vi.fn>) {
  let client = { request } as unknown as AppServerClient;
  const required = new Map<string, boolean>();
  const secondPanel = new Map<string, boolean>();
  const failure = vi.fn();
  const subscriptions = new ThreadSubscriptions(
    () => client,
    () => [...required, ...secondPanel].map(([threadId, canResume]) => ({ threadId, canResume })),
    failure,
  );
  return {
    subscriptions,
    client,
    required,
    secondPanel,
    failure,
    replaceClient: (next: AppServerClient) => {
      client = next;
    },
  };
}

function startCreationDuringChildRestore() {
  const created = deferred();
  const request = vi.fn().mockResolvedValue({});
  const fixture = subscriptionFixture(request);
  const creating = fixture.subscriptions.activate(null, () => created.promise);
  fixture.subscriptions.record("created", fixture.client);
  fixture.required.set("child", true);
  fixture.subscriptions.reconcile();
  expect(request).toHaveBeenCalledExactlyOnceWith("thread/resume", { threadId: "child", excludeTurns: true });
  return { fixture, request, created, creating };
}
