import { batch, computed, signal } from "@preact/signals";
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
import type { ObservedResult } from "../../shared/async/observed-result";
import { OwnerLifetime } from "../../shared/async/owner-lifetime";

import type { SettingsResources } from "../application/resources";

type SettingsResourceLifecycleState = { kind: "idle" } | { kind: "loading" } | { kind: "failed"; error: string };

type MutationScope = "hooks" | "archivedThreads";

const resourceLabels = { hooks: "hooks", archivedThreads: "archived threads", models: "models" } as const;
export class SettingsTabResources {
  private readonly lifetime = new OwnerLifetime();
  private autoLoadStarted = false;

  private readonly results = {
    models: signal<ObservedResult<readonly ModelMetadata[]> | null>(null),
    hooks: signal<ObservedResult<HookCatalog> | null>(null),
    archivedThreads: signal<ObservedResult<readonly Thread[]> | null>(null),
  };
  private readonly mutations = { hooks: signal<symbol | null>(null), archivedThreads: signal<symbol | null>(null) };
  private observations: (() => void)[] = [];
  readonly models = computed(() => sortedModelMetadata(this.results.models.value?.value ?? []));

  constructor(
    private resources: SettingsResources,
    private readonly notify: (message: string) => void,
  ) {}

  activate(): void {
    if (this.observations.length) return;
    this.lifetime.activate();
    const { queries, threadCatalog } = this.resources;
    batch(() => {
      this.observations = [
        queries.watchModels((result) => {
          this.results.models.value = result;
        }),
        queries.watchHooks((result) => {
          this.results.hooks.value = result;
        }),
        threadCatalog.watchArchivedThreads((result) => {
          this.results.archivedThreads.value = result;
        }),
      ];
    });
  }

  replaceResources(next: SettingsResources): void {
    if (next === this.resources) return;
    this.unsubscribe();
    this.resources = next;
    this.autoLoadStarted = false;
    batch(() => {
      this.mutations.hooks.value = null;
      this.mutations.archivedThreads.value = null;
      if (this.lifetime.isActive()) this.activate();
      else for (const result of Object.values(this.results)) result.value = null;
    });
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
      if (scope && this.mutations[scope].value) return;
      try {
        await load();
      } catch {
        if (failureNotified || !this.lifetime.isCurrent(lifetime) || this.resources !== resources) return;
        failureNotified = true;
        this.notify("Could not refresh all Codex details.");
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

  archivedThreads() {
    return { threads: this.results.archivedThreads.value?.value ?? null, ...this.lifecycle("archivedThreads") };
  }

  hooks() {
    return { catalog: this.results.hooks.value?.value ?? null, ...this.lifecycle("hooks") };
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
  effortOptions(modelIdOrName: string | null): ReasoningEffort[] {
    const model = findModelMetadataByIdOrName(this.results.models.value?.value ?? [], modelIdOrName);
    return supportedEffortsForModelMetadata(model);
  }

  effortSupported(modelIdOrName: string | null, effort: ReasoningEffort | null): boolean {
    return !effort || this.effortOptions(modelIdOrName).includes(effort);
  }

  private async runOperation(scope: MutationScope, label: string, write: (r: SettingsResources) => Promise<unknown>) {
    if (scope === "archivedThreads" && !this.lifetime.isActive()) return;
    const pending = this.mutations[scope];
    if (this.results[scope].value?.isFetching || pending.value) return;
    const resources = this.resources;
    const operation = Symbol();
    pending.value = operation;
    try {
      await write(resources);
    } catch (error) {
      if (pending.value === operation && this.lifetime.isActive()) this.notify(`Could not ${label}: ${errorMessage(error)}`);
    } finally {
      if (pending.value === operation) pending.value = null;
    }
  }
  lifecycle(id: keyof typeof resourceLabels): SettingsResourceLifecycleState {
    if (id !== "models" && this.mutations[id].value) return { kind: "loading" };
    const result = this.results[id].value;
    if (result?.isFetching) return { kind: "loading" };
    if (result?.error) return { kind: "failed", error: `Could not load ${resourceLabels[id]}: ${result.error.message}` };
    return { kind: "idle" };
  }

  private unsubscribe(): void {
    for (const stop of this.observations) stop();
    this.observations = [];
  }
}
