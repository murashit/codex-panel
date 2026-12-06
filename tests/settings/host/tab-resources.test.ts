import { describe, expect, it, onTestFinished, vi } from "vitest";

import { SettingsTabResources } from "../../../src/settings/host/tab-resources";
import { deferred, expectPending, waitForAsyncWork } from "../../support/async";
import { appServerThread, hook, model, settingsClient, settingsResources } from "../test-support";

describe("SettingsTabResources", () => {
  it.each([
    { view: "hidden", replaced: false, reportsError: false },
    { view: "hidden", replaced: true, reportsError: false },
    { view: "reopened", replaced: false, reportsError: true },
    { view: "reopened", replaced: true, reportsError: false },
  ])("delivers pending hook errors to the current view ($view, replaced=$replaced)", async ({ view, replaced, reportsError }) => {
    const { controller, client, notify } = controllerFixture();
    const write = deferred<void>();
    client.requestHandlers["config/batchWrite"].mockReturnValueOnce(write.promise);
    const mutation = controller.trustHook(hook({ trustStatus: "untrusted" }));
    controller.dispose();
    if (replaced) controller.replaceResources(settingsResources());
    if (view === "reopened") controller.activate();
    expect(controller.lifecycle("hooks").kind).toBe(replaced ? "idle" : "loading");

    write.reject(new Error("write failed"));
    await mutation;

    expect(notify.mock.calls).toEqual(reportsError ? [["Could not trust hook: write failed"]] : []);
    expect(controller.lifecycle("hooks").kind).toBe("idle");
  });

  it("refreshes the archived catalog while models are loading and stops publishing when hidden", async () => {
    const { controller, client } = controllerFixture();
    const loading = deferred<{ data: ReturnType<typeof model>[] }>();
    client.requestHandlers["model/list"].mockReturnValueOnce(loading.promise);
    const first = controller.refresh();
    await waitForAsyncWork(() => expect(controller.archivedThreads().threads?.map((thread) => thread.id)).toEqual(["thread-archived"]));
    expect(controller.lifecycle("models").kind).toBe("loading");
    expect(controller.canRefresh()).toBe(true);

    client.requestHandlers["thread/list"].mockResolvedValue({ data: [appServerThread("new-archive")] });
    const second = controller.refresh();
    await waitForAsyncWork(() => expect(controller.archivedThreads().threads?.map((thread) => thread.id)).toEqual(["new-archive"]));
    controller.dispose();
    loading.resolve({ data: [model("late-model")] });
    await Promise.all([first, second]);

    expect(controller.models.value).toEqual([]);
    controller.activate();
    expect(controller.models.value.map((item) => item.model)).toEqual(["late-model"]);
  });

  it("keeps a reopened hook control locked until the write and its catalog refresh settle", async () => {
    const { controller, client } = controllerFixture({ hooks: [hook({ enabled: false })] });
    await controller.refresh();
    const write = deferred<void>();
    client.requestHandlers["config/batchWrite"].mockReturnValueOnce(write.promise);
    const mutation = controller.setHookEnabled(hook({ enabled: false }), true);
    controller.dispose();
    controller.activate();
    controller.maybeAutoLoad();

    await controller.setHookEnabled(hook({ enabled: false }), true);
    expect(controller.lifecycle("hooks").kind).toBe("loading");
    expect(client.requestHandlers["config/batchWrite"]).toHaveBeenCalledTimes(1);
    expect(client.requestHandlers["hooks/list"]).toHaveBeenCalledTimes(1);

    const refresh = deferred<void>();
    client.requestHandlers["hooks/list"].mockImplementationOnce(async () => {
      await refresh.promise;
      return { data: [{ cwd: "/vault", hooks: [hook({ enabled: true })], warnings: [], errors: [] }] };
    });
    write.resolve();
    await waitForAsyncWork(() => expect(client.requestHandlers["hooks/list"]).toHaveBeenCalledTimes(2));
    expect(controller.hooks()).toMatchObject({ kind: "loading", catalog: { hooks: [{ enabled: false }] } });
    await controller.setHookEnabled(hook({ enabled: false }), true);
    expect(client.requestHandlers["config/batchWrite"]).toHaveBeenCalledOnce();

    await expectPending(mutation);
    refresh.resolve();
    await mutation;
    expect(controller.hooks()).toMatchObject({ kind: "idle", catalog: { hooks: [{ enabled: true }] } });
  });

  it("loads the current hook catalog when the view reopens after an earlier load", async () => {
    const hooks = [hook({ key: "first" })];
    const { controller } = controllerFixture({ hooks });
    controller.maybeAutoLoad();
    await waitForAsyncWork(() => expect(controller.hooks().catalog?.hooks[0]?.key).toBe("first"));
    controller.dispose();
    hooks[0] = hook({ key: "second" });
    controller.activate();
    controller.maybeAutoLoad();
    await waitForAsyncWork(() => expect(controller.hooks().catalog?.hooks[0]?.key).toBe("second"));
  });

  it.each(["hooks", "archivedThreads"] as const)(
    "keeps replacement %s data and its pending operation when an old write fails",
    async (kind) => {
      const { controller, client, notify } = controllerFixture();
      const replacement = resourceFixture({ hooks: [hook({ key: "replacement" })], threads: [appServerThread("replacement")] });
      const method = kind === "hooks" ? "config/batchWrite" : "thread/unarchive";
      const mutate = (key: string) =>
        kind === "hooks" ? controller.trustHook(hook({ key, trustStatus: "untrusted" })) : controller.restoreArchivedThread(key);
      const oldWrite = deferred<void>();
      client.requestHandlers[method].mockReturnValueOnce(oldWrite.promise);
      const old = mutate("old");
      controller.replaceResources(replacement.resources);
      await controller.refresh();
      const currentWrite = deferred<unknown>();
      replacement.client.requestHandlers[method].mockReturnValueOnce(currentWrite.promise);
      const current = mutate("replacement");
      oldWrite.reject(new Error("old context"));
      await old;

      expect(controller.hooks().catalog?.hooks[0]?.key).toBe("replacement");
      expect(controller.archivedThreads().threads?.[0]?.id).toBe("replacement");
      expect(controller.lifecycle(kind).kind).toBe("loading");
      expect(notify).not.toHaveBeenCalled();
      currentWrite.resolve(kind === "hooks" ? {} : { thread: appServerThread("replacement") });
      await current;
      expect(controller.lifecycle(kind).kind).toBe("idle");
    },
  );

  it("locks conflicting archived writes across reopening while other sections refresh and catalog changes arrive", async () => {
    const { controller, resources, client } = controllerFixture();
    await controller.refresh();
    const restore = deferred<{ thread: ReturnType<typeof appServerThread> }>();
    client.requestHandlers["thread/unarchive"].mockReturnValueOnce(restore.promise);
    const pending = controller.restoreArchivedThread("thread-archived");
    await controller.deleteArchivedThread("thread-archived");
    controller.dispose();
    controller.activate();
    expect(controller.canRefresh()).toBe(true);
    client.requestHandlers["model/list"].mockResolvedValue({ data: [model("new-model")] });
    await controller.refresh();
    await controller.deleteArchivedThread("thread-archived");

    expect(controller.models.value.map((item) => item.model)).toEqual(["new-model"]);
    expect(client.requestHandlers["hooks/list"]).toHaveBeenCalledTimes(2);
    expect(client.requestHandlers["thread/list"]).toHaveBeenCalledTimes(1);
    expect(client.requestHandlers["thread/delete"]).not.toHaveBeenCalled();
    expect(client.requestHandlers["thread/unarchive"]).toHaveBeenCalledExactlyOnceWith({ threadId: "thread-archived" });
    resources.threadCatalog.facts.apply({ type: "thread-unarchived", threadId: "thread-archived" });
    expect(controller.archivedThreads()).toMatchObject({ kind: "loading", threads: [] });

    restore.resolve({ thread: appServerThread("thread-archived") });
    await pending;
    expect(controller.archivedThreads()).toMatchObject({ kind: "idle", threads: [] });
  });

  it("keeps a failed restore out of the catalog and allows retry", async () => {
    const { controller, client, notify } = controllerFixture();
    await controller.refresh();
    client.requestHandlers["thread/unarchive"].mockRejectedValueOnce(new Error("restore failed"));
    await controller.restoreArchivedThread("thread-archived");
    expect(notify).toHaveBeenCalledExactlyOnceWith("Could not restore archived thread: restore failed");
    expect(controller.archivedThreads()).toMatchObject({ kind: "idle", threads: [{ id: "thread-archived" }] });
    await controller.restoreArchivedThread("thread-archived");
    expect(client.requestHandlers["thread/unarchive"]).toHaveBeenCalledTimes(2);
  });
});

function resourceFixture(options?: Parameters<typeof settingsClient>[0]) {
  const client = settingsClient(options);
  const resources = settingsResources(client);
  return { client, resources };
}

function controllerFixture(options?: Parameters<typeof settingsClient>[0]) {
  const fixture = resourceFixture(options);
  const notify = vi.fn();
  const controller = new SettingsTabResources(fixture.resources, notify);
  controller.activate();
  onTestFinished(() => controller.dispose());
  return { ...fixture, notify, controller };
}
