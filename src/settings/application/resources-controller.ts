import { type ActorRefFrom, createActor, fromPromise, toPromise } from "xstate";
import {
  findModelMetadataByIdOrName,
  type HookCatalog,
  type HookItem,
  type ModelMetadata,
  type ReasoningEffort,
  sortedModelMetadata,
  supportedEffortsForModelMetadata,
} from "../../domain/runtime/catalog";
import { errorMessage } from "../../domain/text/error-message";
import type { Thread } from "../../domain/threads/model";
import type { ThreadCatalogArchivedReader } from "../../features/threads/catalog/thread-catalog";
import type { ThreadMutationCommands } from "../../features/threads/workflows/thread-mutation-commands";
import type { ResultObservation } from "../../shared/async/observed-result";
import { OwnerLifetime } from "../../shared/async/owner-lifetime";

interface SettingsResourcesControllerCallbacks {
  display(): void;
  notify(message: string): void;
}

type SettingsResourceLifecycleState = { kind: "idle" } | { kind: "loading" } | { kind: "failed"; error: string };

interface SettingsResourcesSnapshot {
  archivedThreads: readonly Thread[] | null;
  archivedThreadsLifecycle: SettingsResourceLifecycleState;
  hookCatalog: HookCatalog | null;
  hooksLifecycle: SettingsResourceLifecycleState;
  modelsLifecycle: SettingsResourceLifecycleState;
}

type MutationScope = "hooks" | "archivedThreads";
const mutation = fromPromise<unknown, () => Promise<unknown>>(({ input }) => input());
const resourceLabels = { hooks: "hooks", archivedThreads: "archived threads", models: "models" } as const;
export class SettingsResourcesController {
  private readonly lifetime = new OwnerLifetime();
  private autoLoadStarted = false;

  private observations: ReturnType<typeof watchSettingsResources> | null = null;
  private readonly mutations = new Map<MutationScope, ActorRefFrom<typeof mutation>>();
  constructor(
    private resources: SettingsResources,
    private readonly callbacks: SettingsResourcesControllerCallbacks,
  ) {}

  activate(): void {
    if (this.observations && this.lifetime.isActive()) return;
    this.lifetime.activate();
    const resources = this.resources;
    this.observations = null;
    this.observations = watchSettingsResources(resources, () => {
      if (this.observations && this.resources === resources && this.lifetime.isActive()) this.callbacks.display();
    });
    this.callbacks.display();
  }

  replaceResources(next: SettingsResources): void {
    if (next === this.resources) return;
    this.unsubscribe();
    this.resources = next;
    this.autoLoadStarted = false;
    this.observations = null;
    for (const actor of this.mutations.values()) actor.stop();
    this.mutations.clear();
    if (this.lifetime.isActive()) this.activate();
  }

  maybeAutoLoad(): void {
    if (this.autoLoadStarted) return;
    void this.refresh({ forceModels: false });
  }

  dispose(): void {
    this.lifetime.dispose();
    this.autoLoadStarted = false;
    this.unsubscribe();
  }

  async refresh(options: { forceModels?: boolean } = {}): Promise<void> {
    const lifetime = this.lifetime.signal();
    if (!this.lifetime.isCurrent(lifetime)) return;
    this.autoLoadStarted = true;
    let failureNotified = false;
    const resources = this.resources;
    const refresh = async (load: () => Promise<unknown>, scope?: MutationScope) => {
      if (scope && this.mutations.has(scope)) return;
      try {
        await load();
      } catch {
        if (failureNotified || !this.lifetime.isCurrent(lifetime) || this.resources !== resources) return;
        failureNotified = true;
        this.callbacks.notify("Could not refresh all Codex details.");
      }
    };
    await Promise.all([
      refresh(() => (options.forceModels === false ? resources.queries.fetchModels() : resources.queries.refreshModels())),
      refresh(() => resources.queries.refreshHooks(), "hooks"),
      refresh(() => resources.threadCatalog.refreshArchivedThreads(), "archivedThreads"),
    ]);
  }

  canRefresh(): boolean {
    return (
      this.lifecycle("models").kind !== "loading" ||
      this.lifecycle("hooks").kind !== "loading" ||
      this.lifecycle("archivedThreads").kind !== "loading"
    );
  }

  snapshot(): SettingsResourcesSnapshot {
    return {
      archivedThreads: this.observations?.archivedThreads.read().value ?? null,
      archivedThreadsLifecycle: this.lifecycle("archivedThreads"),
      hookCatalog: this.observations?.hooks.read().value ?? null,
      hooksLifecycle: this.lifecycle("hooks"),
      modelsLifecycle: this.lifecycle("models"),
    };
  }

  trustHook(hook: HookItem) {
    return this.runOperation("hooks", "trust hook", (r) => r.queries.trustHook(hook));
  }
  setHookEnabled(hook: HookItem, enabled: boolean) {
    return this.runOperation("hooks", "update hook", (r) => r.queries.setHookEnabled(hook, enabled));
  }
  restoreArchivedThread(threadId: string) {
    return this.runOperation("archivedThreads", "restore archived thread", (r) => r.threadMutations.restoreThread(threadId));
  }
  deleteArchivedThread(threadId: string) {
    return this.runOperation("archivedThreads", "delete archived thread", (r) => r.threadMutations.deleteThread(threadId));
  }
  modelMetadata(): ModelMetadata[] {
    return sortedModelMetadata(this.observations?.models.read().value ?? []);
  }

  effortOptions(modelIdOrName: string | null): ReasoningEffort[] {
    const model = findModelMetadataByIdOrName(this.observations?.models.read().value ?? [], modelIdOrName);
    return supportedEffortsForModelMetadata(model);
  }

  effortSupported(modelIdOrName: string | null, effort: ReasoningEffort | null): boolean {
    return !effort || this.effortOptions(modelIdOrName).includes(effort);
  }

  private async runOperation(scope: MutationScope, label: string, write: (r: SettingsResources) => Promise<unknown>) {
    if (scope === "archivedThreads" && !this.lifetime.isActive()) return;
    if (this.observations?.[scope].read().isFetching || this.mutations.has(scope)) return;
    const resources = this.resources;
    const actor = createActor(mutation, { input: () => write(resources) });
    this.mutations.set(scope, actor);
    const done = toPromise(actor);
    actor.start();
    this.callbacks.display();
    try {
      await done;
    } catch (error) {
      if (this.mutations.get(scope) === actor && this.lifetime.isActive())
        this.callbacks.notify(`Could not ${label}: ${errorMessage(error)}`);
    } finally {
      if (this.mutations.get(scope) === actor) {
        this.mutations.delete(scope);
        if (this.lifetime.isActive()) this.callbacks.display();
      }
    }
  }
  private lifecycle(id: keyof typeof resourceLabels): SettingsResourceLifecycleState {
    if (id !== "models" && this.mutations.has(id)) return { kind: "loading" };
    const result = this.observations?.[id].read();
    if (result?.isFetching) return { kind: "loading" };
    if (result?.error) return { kind: "failed", error: `Could not load ${resourceLabels[id]}: ${result.error.message}` };
    return { kind: "idle" };
  }

  private unsubscribe(): void {
    if (this.observations) {
      for (const observation of Object.values(this.observations)) observation.close();
    }
  }
}

function watchSettingsResources(resources: SettingsResources, changed: () => void) {
  return {
    models: resources.queries.watchModels(changed),
    hooks: resources.queries.watchHooks(changed),
    archivedThreads: resources.threadCatalog.watchArchivedThreads(changed),
  };
}

export interface SettingsResources {
  readonly queries: SettingsResourceQueries;
  readonly threadCatalog: ThreadCatalogArchivedReader;
  readonly threadMutations: Pick<ThreadMutationCommands, "restoreThread" | "deleteThread">;
}

interface SettingsResourceQueries {
  watchModels(changed: () => void): ResultObservation<readonly ModelMetadata[]>;
  watchHooks(changed: () => void): ResultObservation<HookCatalog>;
  fetchModels(): Promise<readonly ModelMetadata[]>;
  refreshModels(): Promise<readonly ModelMetadata[]>;
  refreshHooks(): Promise<void>;
  trustHook(hook: HookItem): Promise<void>;
  setHookEnabled(hook: HookItem, enabled: boolean): Promise<void>;
}
