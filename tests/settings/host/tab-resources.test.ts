import { describe, expect, it, vi } from "vitest";

import type { HookCatalog, HookItem, ModelMetadata } from "../../../src/domain/runtime/catalog";
import type { Thread } from "../../../src/domain/threads/model";
import type { SettingsResources } from "../../../src/settings/application/resources";
import { SettingsTabResources } from "../../../src/settings/host/tab-resources";
import type { ObservedResult } from "../../../src/shared/async/observed-result";
import { deferred } from "../../support/async";
import { modelMetadataFixture } from "../../support/model-metadata";
import { panelThreadFixture } from "../../support/panel-thread";

describe("SettingsTabResources", () => {
  it.each([
    { reopened: false, replaced: false },
    { reopened: false, replaced: true },
    { reopened: true, replaced: false },
    { reopened: true, replaced: true },
  ])("delivers hook mutation failures to the current view (reopened=$reopened, replaced=$replaced)", async ({ reopened, replaced }) => {
    const { controller, resources, notify } = controllerFixture();
    const write = deferred<void>();
    resources.queries.trustHook.mockReturnValue(write.promise);
    controller.activate();
    const mutation = controller.trustHook(hookFixture());
    controller.dispose();
    if (replaced) controller.replaceResources(resourceFixture().resources);
    if (reopened) controller.activate();
    expect(controller.lifecycle("hooks").kind).toBe(replaced ? "idle" : "loading");
    write.reject(new Error("write failed"));
    await mutation;
    expect(notify).toHaveBeenCalledTimes(reopened && !replaced ? 1 : 0);
    expect(controller.lifecycle("hooks").kind).toBe("idle");
    controller.dispose();
  });

  it("publishes archived thread catalog updates", () => {
    const { controller, archived } = controllerFixture();
    controller.activate();

    archived.emit([panelThreadFixture({ id: "thread-archived", preview: "Archived elsewhere", archived: true })]);

    expect(controller.archivedThreads().threads?.map((thread) => thread.preview)).toEqual(["Archived elsewhere"]);
    expect(controller.lifecycle("archivedThreads").kind).toBe("idle");
  });

  it("refreshes completed sections while another resource remains loading", async () => {
    const { controller, resources, models, archived } = controllerFixture();
    const firstModels = deferred<readonly ModelMetadata[]>();
    resources.queries.refreshModels.mockReturnValue(firstModels.promise);
    controller.activate();

    const firstRefresh = controller.refresh();
    models.emit(null, { isFetching: true });
    archived.emit([panelThreadFixture({ id: "thread-old", preview: "Old", archived: true })]);
    expect(controller.canRefresh()).toBe(true);
    expect(controller.archivedThreads().threads?.map((thread) => thread.preview)).toEqual(["Old"]);
    const secondRefresh = controller.refresh();
    archived.emit([panelThreadFixture({ id: "thread-new", preview: "New", archived: true })]);

    expect(resources.threadCatalog.refreshArchivedThreads).toHaveBeenCalledTimes(2);
    expect(resources.queries.refreshHooks).toHaveBeenCalledTimes(2);
    expect(controller.lifecycle("models").kind).toBe("loading");
    expect(controller.archivedThreads().threads?.map((thread) => thread.preview)).toEqual(["New"]);

    const loadedModels = [modelMetadataFixture("gpt-old")];
    models.emit(loadedModels);
    firstModels.resolve(loadedModels);
    await Promise.all([firstRefresh, secondRefresh]);

    expect(controller.models.value.map((item) => item.model)).toEqual(["gpt-old"]);
    expect(controller.archivedThreads().threads?.map((thread) => thread.preview)).toEqual(["New"]);
  });

  it("does not display dynamic refresh results after disposal", async () => {
    const { controller, resources, models } = controllerFixture();
    const loading = deferred<readonly ModelMetadata[]>();
    resources.queries.refreshModels.mockReturnValue(loading.promise);
    models.emit([modelMetadataFixture("gpt-cached")]);
    controller.activate();
    expect(controller.models.value.map((item) => item.model)).toEqual(["gpt-cached"]);
    const refresh = controller.refresh();

    controller.dispose();
    models.emit([]);
    loading.resolve([]);
    await refresh;

    expect(controller.models.value.map((item) => item.model)).toEqual(["gpt-cached"]);
  });

  it("reloads hooks after the settings view is hidden and shown again", async () => {
    const { controller, resources, hooks } = controllerFixture();
    const firstHooks = deferred<void>();
    resources.queries.refreshHooks.mockReturnValueOnce(firstHooks.promise);
    controller.activate();
    controller.maybeAutoLoad();
    controller.dispose();
    firstHooks.resolve(undefined);
    await firstHooks.promise;

    controller.activate();
    controller.maybeAutoLoad();
    hooks.emit(hookCatalog(hookFixture({ key: "hook-after-reopen" })));

    expect(controller.hooks().catalog?.hooks).toEqual([expect.objectContaining({ key: "hook-after-reopen" })]);
    expect(resources.queries.refreshHooks).toHaveBeenCalledTimes(2);
  });

  it("settles a pending hook mutation after the settings view is hidden and shown again", async () => {
    const { controller, resources, hooks } = controllerFixture();
    const write = deferred<void>();
    resources.queries.trustHook.mockReturnValue(write.promise);
    controller.activate();
    const mutation = controller.trustHook(hookFixture({ trustStatus: "untrusted" }));
    controller.dispose();
    controller.activate();
    controller.maybeAutoLoad();

    expect(resources.queries.refreshHooks).not.toHaveBeenCalled();
    hooks.emit(hookCatalog(hookFixture({ key: "hook-after-write" })));
    write.resolve(undefined);
    await mutation;

    expect(controller.hooks().catalog?.hooks).toEqual([expect.objectContaining({ key: "hook-after-write" })]);
    expect(controller.lifecycle("hooks")).toEqual({ kind: "idle" });
  });

  it.each([true, false])("locks hook controls until the enabled=%s operation settles", async (enabled) => {
    const { controller, resources, hooks } = controllerFixture();
    const write = deferred<void>();
    resources.queries.setHookEnabled.mockReturnValue(write.promise);
    controller.activate();
    const hook = hookFixture({ enabled: !enabled });

    const mutation = controller.setHookEnabled(hook, enabled);
    expect(resources.queries.setHookEnabled).toHaveBeenCalledExactlyOnceWith(hook, enabled);
    expect(controller.lifecycle("hooks")).toEqual({ kind: "loading" });
    await controller.setHookEnabled(hook, !enabled);
    expect(resources.queries.setHookEnabled).toHaveBeenCalledOnce();

    hooks.emit(hookCatalog(hookFixture({ enabled })));
    write.resolve(undefined);
    await mutation;

    expect(controller.hooks().catalog?.hooks).toEqual([expect.objectContaining({ key: "hook-key", enabled })]);
    expect(controller.lifecycle("hooks")).toEqual({ kind: "idle" });
  });

  it("keeps hook operation failures out of catalog state", async () => {
    const { controller, resources, hooks, notify } = controllerFixture();
    resources.queries.trustHook.mockRejectedValue(new Error("write failed"));
    controller.activate();

    await controller.trustHook(hookFixture({ trustStatus: "untrusted" }));
    expect(controller.lifecycle("hooks").kind).toBe("idle");
    expect(notify).toHaveBeenCalledExactlyOnceWith("Could not trust hook: write failed");

    controller.dispose();
    controller.activate();
    await controller.refresh();
    hooks.emit(hookCatalog(hookFixture({ key: "hook-refreshed" })));

    expect(controller.lifecycle("hooks")).toEqual({ kind: "idle" });
    expect(controller.hooks().catalog?.hooks).toEqual([expect.objectContaining({ key: "hook-refreshed" })]);
  });

  it("does not publish an old-context hook mutation over replacement resources", async () => {
    const { controller, resources, hooks, notify } = controllerFixture();
    const oldWrite = deferred<void>();
    resources.queries.trustHook.mockReturnValue(oldWrite.promise);
    controller.activate();
    const oldMutation = controller.trustHook(hookFixture({ trustStatus: "untrusted" }));
    const replacement = resourceFixture();
    controller.replaceResources(replacement.resources);
    await controller.refresh();
    replacement.hooks.emit(hookCatalog(hookFixture({ key: "hook-new-context" })));
    expect(controller.hooks().catalog?.hooks).toEqual([expect.objectContaining({ key: "hook-new-context" })]);

    const newWrite = deferred<void>();
    replacement.resources.queries.trustHook.mockReturnValue(newWrite.promise);
    const currentMutation = controller.trustHook(hookFixture({ trustStatus: "untrusted" }));
    hooks.emit(hookCatalog(hookFixture({ key: "hook-old-context" })));
    oldWrite.reject(new Error("Old context failed"));
    await oldMutation;

    expect(controller.hooks().catalog?.hooks).toEqual([expect.objectContaining({ key: "hook-new-context" })]);
    expect(controller.lifecycle("hooks").kind).toBe("loading");
    expect(notify).not.toHaveBeenCalled();
    newWrite.resolve(undefined);
    await currentMutation;
    expect(controller.lifecycle("hooks").kind).toBe("idle");
  });

  it("refreshes models and hooks while an archived thread operation is loading", async () => {
    const { controller, resources, models, hooks, archived } = controllerFixture();
    const restoreResult = deferred<Thread>();
    resources.threadMutations.restoreThread.mockReturnValue(restoreResult.promise);
    controller.activate();
    await controller.refresh();
    archived.emit([panelThreadFixture({ id: "thread-old", preview: "Old archived", archived: true })]);

    const restore = controller.restoreArchivedThread("thread-old");
    expect(controller.canRefresh()).toBe(true);
    await controller.refresh();
    models.emit([modelMetadataFixture("gpt-new")]);
    hooks.emit(hookCatalog(hookFixture({ key: "hook-new" })));

    expect(resources.threadCatalog.refreshArchivedThreads).toHaveBeenCalledOnce();
    expect(resources.queries.refreshModels).toHaveBeenCalledTimes(2);
    expect(resources.queries.refreshHooks).toHaveBeenCalledTimes(2);
    expect(controller.models.value.map((item) => item.model)).toEqual(["gpt-new"]);
    expect(controller.hooks().catalog?.hooks).toEqual([expect.objectContaining({ key: "hook-new" })]);
    expect(controller.archivedThreads().threads?.map((thread) => thread.preview)).toEqual(["Old archived"]);

    restoreResult.resolve(panelThreadFixture({ id: "thread-old" }));
    await restore;
  });

  it("rejects a conflicting archived mutation while one is pending, including after reopening", async () => {
    const { controller, resources } = controllerFixture();
    const restoreResult = deferred<Thread>();
    resources.threadMutations.restoreThread.mockReturnValue(restoreResult.promise);

    const restore = controller.restoreArchivedThread("thread-old");
    await controller.deleteArchivedThread("thread-old");
    controller.dispose();
    controller.activate();
    const deletion = controller.deleteArchivedThread("thread-old");

    expect(resources.threadMutations.restoreThread).toHaveBeenCalledExactlyOnceWith("thread-old");
    expect(resources.threadMutations.deleteThread).not.toHaveBeenCalled();
    restoreResult.resolve(panelThreadFixture({ id: "thread-old" }));
    await Promise.all([restore, deletion]);

    expect(controller.lifecycle("archivedThreads").kind).toBe("idle");
    expect(resources.threadMutations.deleteThread).not.toHaveBeenCalled();
  });

  it("keeps archived operation failures out of catalog state", async () => {
    const { controller, resources, archived, notify } = controllerFixture();
    resources.threadMutations.restoreThread.mockRejectedValue(new Error("restore failed"));
    controller.activate();

    await controller.restoreArchivedThread("thread-old");
    expect(controller.lifecycle("archivedThreads").kind).toBe("idle");
    expect(notify).toHaveBeenCalledExactlyOnceWith("Could not restore archived thread: restore failed");

    controller.dispose();
    controller.activate();
    await controller.refresh();
    archived.emit([panelThreadFixture({ id: "thread-refreshed", archived: true })]);

    expect(controller.lifecycle("archivedThreads")).toEqual({ kind: "idle" });
    expect(controller.archivedThreads().threads?.map((thread) => thread.id)).toEqual(["thread-refreshed"]);
  });

  it("does not publish an old-context archived mutation over replacement resources", async () => {
    const { controller, resources, notify } = controllerFixture();
    const oldRestore = deferred<Thread>();
    resources.threadMutations.restoreThread.mockReturnValue(oldRestore.promise);
    controller.activate();
    const staleMutation = controller.restoreArchivedThread("thread-old");
    const replacement = resourceFixture();
    controller.replaceResources(replacement.resources);
    await controller.refresh();
    replacement.archived.emit([panelThreadFixture({ id: "thread-new", archived: true })]);
    expect(controller.archivedThreads().threads?.map((thread) => thread.id)).toEqual(["thread-new"]);

    oldRestore.reject(new Error("Old context failed"));
    await staleMutation;

    expect(controller.archivedThreads().threads?.map((thread) => thread.id)).toEqual(["thread-new"]);
    expect(controller.lifecycle("archivedThreads")).toEqual({ kind: "idle" });
    expect(notify).not.toHaveBeenCalled();
  });

  it("displays the updated archived catalog when a restore finishes", async () => {
    const { controller, resources, archived } = controllerFixture();
    const restoreResult = deferred<Thread>();
    resources.threadMutations.restoreThread.mockReturnValue(restoreResult.promise);
    controller.activate();
    archived.emit([panelThreadFixture({ id: "thread-old", archived: true })]);
    const restore = controller.restoreArchivedThread("thread-old");
    archived.emit([]);
    expect(controller.archivedThreads().threads).toEqual([]);
    expect(controller.lifecycle("archivedThreads").kind).toBe("loading");
    restoreResult.resolve(panelThreadFixture({ id: "thread-old" }));
    await restore;
    expect(controller.archivedThreads()).toMatchObject({ threads: [], kind: "idle" });
  });
});

function controllerFixture() {
  const fixture = resourceFixture();
  const notify = vi.fn();
  return {
    ...fixture,
    notify,
    controller: new SettingsTabResources(fixture.resources, notify),
  };
}

function resourceFixture() {
  const models = observedResults<readonly ModelMetadata[]>();
  const hooks = observedResults<HookCatalog>();
  const archived = observedResults<readonly Thread[]>();
  const resources = {
    queries: {
      watchModels: models.observe,
      watchHooks: hooks.observe,
      fetchModels: vi.fn<SettingsResources["queries"]["fetchModels"]>().mockResolvedValue([]),
      refreshModels: vi.fn<SettingsResources["queries"]["refreshModels"]>().mockResolvedValue([]),
      refreshHooks: vi.fn<SettingsResources["queries"]["refreshHooks"]>().mockResolvedValue(undefined),
      trustHook: vi.fn<SettingsResources["queries"]["trustHook"]>().mockResolvedValue(undefined),
      setHookEnabled: vi.fn<SettingsResources["queries"]["setHookEnabled"]>().mockResolvedValue(undefined),
    },
    threadCatalog: {
      archivedThreadsSnapshot: () => archived.snapshot().value,
      watchArchivedThreads: archived.observe,
      refreshArchivedThreads: vi.fn<SettingsResources["threadCatalog"]["refreshArchivedThreads"]>().mockResolvedValue([]),
    },
    threadMutations: {
      restoreThread: vi
        .fn<SettingsResources["threadMutations"]["restoreThread"]>()
        .mockResolvedValue(panelThreadFixture({ id: "restored" })),
      deleteThread: vi.fn<SettingsResources["threadMutations"]["deleteThread"]>().mockResolvedValue(undefined),
    },
  } satisfies SettingsResources;
  return { resources, models, hooks, archived };
}

function observedResults<T>() {
  let result: ObservedResult<T> = { value: null, error: null, isFetching: false };
  const listeners = new Set<(value: ObservedResult<T>) => void>();
  return {
    snapshot: () => result,
    observe(changed: (value: ObservedResult<T>) => void) {
      listeners.add(changed);
      changed(result);
      return () => listeners.delete(changed);
    },
    emit(value: T | null, state: Partial<Omit<ObservedResult<T>, "value">> = {}) {
      result = { value, error: null, isFetching: false, ...state };
      for (const listener of listeners) listener(result);
    },
  };
}

function hookCatalog(...hooks: HookItem[]): HookCatalog {
  return { hooks, warnings: [], errors: [] };
}

function hookFixture(overrides: Partial<HookItem> = {}): HookItem {
  return {
    key: "hook-key",
    eventName: "postToolUse",
    matcher: "apply_patch",
    handlerSummary: "node hook.js",
    statusMessage: null,
    sourcePath: "/vault/.codex/hooks.json",
    enabled: true,
    isManaged: false,
    currentHash: "hash",
    trustStatus: "trusted",
    ...overrides,
  };
}
