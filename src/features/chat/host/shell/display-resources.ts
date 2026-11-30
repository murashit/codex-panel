import { computed, type ReadonlySignal } from "@preact/signals";
import type { ModelMetadata, SkillMetadata } from "../../../../domain/runtime/catalog";
import { createMetadataResourceDiagnostics, type DiagnosticProbeResult } from "../../../../domain/runtime/diagnostics";
import type { RuntimeConfigSnapshot } from "../../../../domain/runtime/settings";
import type { McpServerRegistration, ToolInventorySnapshot } from "../../../../domain/runtime/tool-inventory";
import type { RateLimitSnapshot } from "../../../../domain/runtime/usage";
import { EMPTY_THREAD_ACTIVITY, type ObserveThreadListActivity } from "../../../../domain/threads/activity";
import type { ThreadGoal } from "../../../../domain/threads/goal";
import type { Thread } from "../../../../domain/threads/model";
import type { ObservedPaginatedResult } from "../../../../shared/async/observed-result";
import { observedSignal } from "../../../../shared/ui/observed-signal";
import type { ThreadCatalogPaginatedActiveReader } from "../../../threads/catalog/thread-catalog";
import type { ChatMetadataSource, ChatThreadGoalQueries, CodexChatHost } from "../contracts";

// Keep the external observation while the selected key is unchanged.
export function resourceFor<K, V>(key: ReadonlySignal<K>, observe: (key: K) => ReadonlySignal<V>) {
  const resource = computed(() => observe(key.value));
  return computed(() => resource.value.value);
}

export function chatResourceSignals(
  metadata: ChatMetadataSource,
  catalog: ThreadCatalogPaginatedActiveReader,
  provider: ReadonlySignal<string | undefined>,
) {
  return {
    threads: observeActiveThreadsResource(catalog),
    models: resourceFor(provider, (key) => observeModelsResource(metadata, key)),
    config: observeRuntimeConfigResource(metadata),
    skills: observeSkillsResource(metadata),
    profiles: observePermissionProfilesProbe(metadata),
    limits: observeRateLimitsResource(metadata),
  };
}

export function observeArchiveBlockedThreadIds(observe: ObserveThreadListActivity) {
  return observedSignal(EMPTY_THREAD_ACTIVITY.archiveBlockedThreadIds, (publish) =>
    observe(({ archiveBlockedThreadIds }) => {
      publish(archiveBlockedThreadIds);
    }),
  );
}

export type ChatToolInventoryDisplayQueries = Pick<CodexChatHost["toolInventoryQueries"], "observe" | "observeMcpRegistrations">;

export interface ActiveThreadsDisplayResource {
  readonly threads: readonly Thread[];
  readonly hasMore: boolean;
  readonly isFetching: boolean;
  readonly isFetchingNextPage: boolean;
  readonly error: string | null;
}

interface MetadataDisplayResource<Value> {
  readonly value: Value;
  readonly probe: DiagnosticProbeResult;
}

const INITIAL_ACTIVE_THREADS: ActiveThreadsDisplayResource = {
  threads: [],
  hasMore: false,
  isFetching: false,
  isFetchingNextPage: false,
  error: null,
};

const INITIAL_METADATA_DIAGNOSTICS = createMetadataResourceDiagnostics();
const INITIAL_SKILLS: MetadataDisplayResource<readonly SkillMetadata[]> = {
  value: [],
  probe: INITIAL_METADATA_DIAGNOSTICS.probes.skills,
};
const INITIAL_RATE_LIMITS: MetadataDisplayResource<RateLimitSnapshot | null> = {
  value: null,
  probe: INITIAL_METADATA_DIAGNOSTICS.probes.rateLimits,
};

export function observeActiveThreadsResource(threadCatalog: ThreadCatalogPaginatedActiveReader) {
  return observedSignal(INITIAL_ACTIVE_THREADS, (publish, current) =>
    threadCatalog.observeActiveThreadsResult((result) => {
      publish(activeThreadsDisplayResource(result, current()));
    }),
  );
}

function observeRuntimeConfigResource(queries: ChatMetadataSource) {
  return observedSignal<RuntimeConfigSnapshot | null>(null, (publish) =>
    queries.observeMetadataResource("runtimeConfig", (resource) => {
      if (resource.value !== undefined) publish(resource.value);
    }),
  );
}

function observeModelsResource(source: ChatMetadataSource, provider: string | undefined) {
  return observedSignal<MetadataDisplayResource<readonly ModelMetadata[]>>(
    { value: [], probe: INITIAL_METADATA_DIAGNOSTICS.probes.models },
    (publish) =>
      source.observeModelsResource(provider, (resource) => {
        publish({ value: resource.value ?? [], probe: resource.probe });
      }),
  );
}

export function observeSkillsResource(queries: ChatMetadataSource) {
  return observedSignal(INITIAL_SKILLS, (publish, current) =>
    queries.observeMetadataResource("skills", (resource) => {
      publish({
        value: resource.value ?? current().value,
        probe: resource.probe,
      });
    }),
  );
}

function observePermissionProfilesProbe(queries: ChatMetadataSource) {
  return observedSignal(INITIAL_METADATA_DIAGNOSTICS.probes.permissionProfiles, (publish) =>
    queries.observeMetadataResource("permissionProfiles", (resource) => {
      publish(resource.probe);
    }),
  );
}

function observeRateLimitsResource(queries: ChatMetadataSource) {
  return observedSignal(INITIAL_RATE_LIMITS, (publish, current) =>
    queries.observeMetadataResource("rateLimits", (resource) => {
      publish({
        value: resource.value === undefined ? current().value : resource.value,
        probe: resource.probe,
      });
    }),
  );
}

export function observeToolInventoryResource(queries: ChatToolInventoryDisplayQueries, threadId: string | null | undefined) {
  return observedSignal<ToolInventorySnapshot | null>(null, (publish) => {
    if (threadId === undefined) return () => undefined;
    return queries.observe(threadId, publish);
  });
}

export function observeMcpRegistrations(queries: ChatToolInventoryDisplayQueries, threadId: string | null) {
  return observedSignal<readonly McpServerRegistration[] | null>(null, (publish) =>
    threadId === null ? () => undefined : queries.observeMcpRegistrations(threadId, publish),
  );
}

export interface ThreadGoalDisplayResource {
  readonly goal: ThreadGoal | null;
  readonly error: string | null;
}

const INITIAL_THREAD_GOAL: ThreadGoalDisplayResource = { goal: null, error: null };

export function observeThreadGoalResource(queries: ChatThreadGoalQueries, threadId: string | null) {
  return observedSignal<ThreadGoalDisplayResource>(INITIAL_THREAD_GOAL, (publish) => {
    if (!threadId) return () => undefined;
    return queries.observe(threadId, (goal, error) => {
      publish({ goal, error });
    });
  });
}

function activeThreadsDisplayResource(
  result: ObservedPaginatedResult<readonly Thread[]>,
  current: ActiveThreadsDisplayResource,
): ActiveThreadsDisplayResource {
  return {
    threads: result.value ?? current.threads,
    hasMore: result.hasMore,
    isFetching: result.isFetching,
    isFetchingNextPage: result.isFetchingNextPage,
    error: result.error?.message ?? null,
  };
}
