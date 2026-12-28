import type { ReadonlySignal } from "@preact/signals";
import type { HookCatalog, HookItem, ModelMetadata } from "../domain/runtime/catalog";
import type { ThreadCatalogArchivedReader } from "../features/threads/catalog/thread-catalog";
import type { ThreadMutationCommands } from "../features/threads/workflows/thread-mutation-commands";
import type { ResultListener } from "../shared/async/observed-result";
import type { CodexPanelSettings } from "./preferences";

export type SettingsResourceLifecycleState = { kind: "idle" } | { kind: "loading" } | { kind: "failed"; error: string };

export interface SettingsResources {
  readonly queries: SettingsResourceQueries;
  readonly threadCatalog: ThreadCatalogArchivedReader;
  readonly threadMutations: Pick<ThreadMutationCommands, "restoreThread" | "deleteThread">;
}

interface SettingsResourceQueries {
  watchModels(changed: ResultListener<readonly ModelMetadata[]>): () => void;
  watchHooks(changed: ResultListener<HookCatalog>): () => void;
  fetchModels(): Promise<readonly ModelMetadata[]>;
  refreshModels(): Promise<readonly ModelMetadata[]>;
  refreshHooks(): Promise<void>;
  trustHook(hook: HookItem): Promise<void>;
  setHookEnabled(hook: HookItem, enabled: boolean): Promise<void>;
}

export interface SettingsTabHost {
  readonly settings: ReadonlySignal<CodexPanelSettings>;
  readonly resources: SettingsResources;
  reloadSettings(): Promise<SettingsResources | null>;
  publishSettings(settings: CodexPanelSettings): Promise<SettingsResources | null>;
}
