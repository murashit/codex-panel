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

import type { SettingsResources } from "../application/resources";

type SettingsResourceLifecycleState = { kind: "idle" } | { kind: "loading" } | { kind: "failed"; error: string };

type MutationScope = "hooks" | "archivedThreads";

const resourceLabels = { hooks: "hooks", archivedThreads: "archived threads", models: "models" } as const;
export class SettingsTabResources {
  readonly deleteConfirmation = signal<string | null>(null);
  private display: { subscriptions: (() => void)[]; loadStarted: boolean } | null = null;

  private readonly results = {
    models: signal<ObservedResult<readonly ModelMetadata[]> | null>(null),
    hooks: signal<ObservedResult<HookCatalog> | null>(null),
    archivedThreads: signal<ObservedResult<readonly Thread[]> | null>(null),
  };
  private readonly mutations = { hooks: signal(false), archivedThreads: signal(false) };
  readonly models = computed(() => sortedModelMetadata(this.results.models.value?.value ?? []));

  constructor(
    private readonly resources: SettingsResources,
    private readonly notify: (message: string) => void,
  ) {}

  activate(): void {
    if (this.display) return;
    const { queries, threadCatalog } = this.resources;
    batch(() => {
      this.display = {
        loadStarted: false,
        subscriptions: [
          queries.watchModels((result) => {
            this.results.models.value = result;
          }),
          queries.watchHooks((result) => {
            this.results.hooks.value = result;
          }),
          threadCatalog.watchArchivedThreads((result) => {
            this.results.archivedThreads.value = result;
          }),
        ],
      };
    });
  }

  replaceResources(next: SettingsResources): SettingsTabResources {
    if (next === this.resources) return this;
    const displayed = this.display !== null;
    this.dispose();
    const replacement = new SettingsTabResources(next, this.notify);
    if (displayed) replacement.activate();
    return replacement;
  }

  maybeAutoLoad(): void {
    if (!this.display || this.display.loadStarted) return;
    void this.refresh({ forceModels: false });
  }

  dispose(): void {
    const display = this.display;
    this.display = null;
    this.deleteConfirmation.value = null;
    if (display) for (const stop of display.subscriptions) stop();
  }

  async refresh(options: { forceModels?: boolean } = {}): Promise<void> {
    const display = this.display;
    if (!display) return;
    display.loadStarted = true;
    let failureNotified = false;
    const resources = this.resources;
    const refresh = async (load: () => Promise<unknown>, scope?: MutationScope) => {
      if (scope && this.mutations[scope].value) return;
      try {
        await load();
      } catch {
        if (failureNotified || this.display !== display) return;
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
    if (!this.display) return;
    const pending = this.mutations[scope];
    if (this.results[scope].peek()?.isFetching || pending.peek()) return;
    const resources = this.resources;
    pending.value = true;
    try {
      await write(resources);
    } catch (error) {
      this.notifyIfDisplayed(`Could not ${label}: ${errorMessage(error)}`);
    } finally {
      pending.value = false;
    }
  }
  private notifyIfDisplayed(message: string): void {
    if (this.display) this.notify(message);
  }

  lifecycle(id: keyof typeof resourceLabels): SettingsResourceLifecycleState {
    if (id !== "models" && this.mutations[id].value) return { kind: "loading" };
    const result = this.results[id].value;
    if (result?.isFetching) return { kind: "loading" };
    if (result?.error) return { kind: "failed", error: `Could not load ${resourceLabels[id]}: ${result.error.message}` };
    return { kind: "idle" };
  }
}
