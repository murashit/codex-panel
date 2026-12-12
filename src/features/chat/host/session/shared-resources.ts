import { computed } from "@preact/signals";
import type { SkillMetadata } from "../../../../domain/runtime/catalog";
import type { MetadataResourceDiagnostics } from "../../../../domain/runtime/diagnostics";
import type { RuntimePermissionProfileSummary } from "../../../../domain/runtime/permissions";
import type { ToolInventorySnapshot } from "../../../../domain/runtime/tool-inventory";
import type { RateLimitSnapshot } from "../../../../domain/runtime/usage";
import type { Thread } from "../../../../domain/threads/model";
import type { RuntimeSettingsResources } from "../../application/runtime/snapshot";
import type { ChatSessionActor } from "../../application/state/actor";
import type { ChatThreadSource, CodexChatHost } from "../contracts";
import { chatResourceSignals } from "../shell/display-resources";

import { observeSelection } from "../shell/state-selector";

export interface SessionSharedResources extends RuntimeSettingsResources {
  display: ReturnType<typeof chatResourceSignals>;
  rateLimitsSnapshot(): RateLimitSnapshot | null | undefined;
  skillsSnapshot(): readonly SkillMetadata[] | null;
  permissionProfilesSnapshot(): readonly RuntimePermissionProfileSummary[] | null;
  activeThreadsSnapshot(): readonly Thread[] | null;
  metadataDiagnosticsSnapshot(): MetadataResourceDiagnostics;
  ensureModels(): Promise<void>;
  toolInventorySnapshot(threadId: string | null): ToolInventorySnapshot | null;
  ensureToolInventory(threadId: string | null): Promise<ToolInventorySnapshot>;
  subscribe(listener: () => void): () => void;
}

export function createSessionSharedResources(
  plugin: Pick<CodexChatHost, "appServerQueries" | "toolInventoryQueries"> & { threadCatalog: ChatThreadSource },
  sessionActor: ChatSessionActor,
): SessionSharedResources {
  const queries = plugin.appServerQueries;
  const modelProvider = sessionActor.select((state) => state.context.runtime.active.modelProvider ?? undefined);
  const display = chatResourceSignals(queries, plugin.threadCatalog, observeSelection(modelProvider));
  const suggestionResources = computed(() => [
    display.config.value,
    display.skills.value,
    display.profiles.value,
    display.threads.value,
    display.models.value,
  ]);
  return {
    display,
    ensureModels: async () => {
      const key = modelProvider.get();
      // Common metadata already loads the default catalog, including optional failures.
      if (typeof key === "string")
        await queries.fetchModels(key).catch(() => {
          // Catalog failures are reported by the resource probe, not as connection failures.
        });
    },
    runtimeConfigSnapshot: () => queries.metadataSnapshot("runtimeConfig"),
    rateLimitsSnapshot: () => queries.metadataSnapshot("rateLimits"),
    modelsSnapshot: () => queries.modelsResourceSnapshot(modelProvider.get()).value ?? null,
    skillsSnapshot: () => queries.metadataSnapshot("skills"),
    permissionProfilesSnapshot: () => queries.metadataSnapshot("permissionProfiles"),
    activeThreadsSnapshot: () => plugin.threadCatalog.activeThreadsSnapshot(),
    metadataDiagnosticsSnapshot: () => queries.metadataDiagnosticsSnapshot(modelProvider.get()),
    toolInventorySnapshot: (threadId) => plugin.toolInventoryQueries.snapshot(threadId),
    ensureToolInventory: (threadId) => plugin.toolInventoryQueries.ensure(threadId),
    subscribe: (listener) => suggestionResources.subscribe(listener),
  };
}
