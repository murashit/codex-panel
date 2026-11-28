import { QueryObserver, type QueryObserverOptions } from "@tanstack/query-core";
import type { HookCatalog, HookItem, ModelMetadata } from "../../domain/runtime/catalog";
import {
  createMetadataResourceDiagnostics,
  type DiagnosticProbeId,
  type DiagnosticProbeResult,
  diagnosticProbeError,
  diagnosticProbeOk,
  type MetadataResourceDiagnostics,
} from "../../domain/runtime/diagnostics";
import {
  EMPTY_METADATA_SNAPSHOT_VALUES,
  type MetadataValues,
  type SharedServerMetadataResourceFor,
  type SharedServerMetadataResourceId,
  type SharedServerMetadataSnapshotValues,
} from "../../domain/runtime/metadata";
import type { ResultObservation } from "../../shared/async/observed-result";
import { runtimeConfigSnapshotFromAppServerConfig } from "../protocol/runtime-config";
import { accountRateLimitsSummaryFromResponse, rateLimitSnapshotFromAccountRateLimitsResponse } from "../protocol/runtime-metrics";
import {
  listHookCatalog,
  listModelMetadata,
  listPermissionProfiles,
  listSkillCatalog,
  setHookItemEnabled,
  trustHookItem,
} from "../services/catalog";
import type { AppServerRequestClient } from "../services/request-client";
import { readAccountRateLimits, readAllowedApprovalsReviewers, readEffectiveConfig } from "../services/runtime-metadata";
import type { AppServerQueryOptions, AppServerQueryScope } from "./query-scope";

const METADATA_QUERY_KEY = ["metadata"] as const;
const MODELS_QUERY_KEY = [...METADATA_QUERY_KEY, "models"] as const;
const RUNTIME_CONFIG_QUERY_KEY = [...METADATA_QUERY_KEY, "runtime-config"] as const;
const SKILLS_QUERY_KEY = [...METADATA_QUERY_KEY, "skills"] as const;
const PERMISSION_PROFILES_QUERY_KEY = [...METADATA_QUERY_KEY, "permission-profiles"] as const;
const RATE_LIMITS_QUERY_KEY = [...METADATA_QUERY_KEY, "rate-limits"] as const;
const HOOKS_QUERY_KEY = [...METADATA_QUERY_KEY, "hooks"] as const;

interface MetadataResourceData<T> {
  readonly value: T;
  readonly summary: string;
}

type CachedMetadata<Id extends SharedServerMetadataResourceId> = { readonly value: MetadataValues[Id] };

type MetadataQueries = {
  readonly [Id in SharedServerMetadataResourceId]: AppServerQueryOptions<CachedMetadata<Id>> & {
    readonly resource: (value: MetadataValues[Id] | undefined) => SharedServerMetadataResourceFor<Id>;
  };
};

export class AppServerMetadataQueries {
  private readonly queries: MetadataQueries;
  private readonly hooksQueryOptions: AppServerQueryOptions<HookCatalog>;

  constructor(private readonly scope: AppServerQueryScope) {
    this.queries = this.createMetadataQueries();
    this.hooksQueryOptions = {
      queryKey: HOOKS_QUERY_KEY,
      queryFn: () => this.scope.runWithClient((client) => listHookCatalog(client, this.scope.context.vaultPath)),
    };
  }

  metadataDiagnosticsSnapshot(modelProvider?: string): MetadataResourceDiagnostics {
    if (this.scope.isDisposed()) return createMetadataResourceDiagnostics();
    return {
      probes: {
        models: this.metadataProbe("models", modelQueryKey(modelProvider)),
        skills: this.metadataProbe("skills"),
        permissionProfiles: this.metadataProbe("permissionProfiles"),
        rateLimits: this.metadataProbe("rateLimits"),
      },
    };
  }

  metadataSnapshot<Id extends SharedServerMetadataResourceId>(id: Id): SharedServerMetadataSnapshotValues[Id] {
    if (this.scope.isDisposed()) return EMPTY_METADATA_SNAPSHOT_VALUES[id];
    const query = this.queries[id];
    const data = this.scope.client.getQueryData<CachedMetadata<Id>>(query.queryKey);
    return data === undefined ? EMPTY_METADATA_SNAPSHOT_VALUES[id] : data.value;
  }

  observeMetadataResource<Id extends SharedServerMetadataResourceId>(
    id: Id,
    listener: (resource: SharedServerMetadataResourceFor<Id>) => void,
  ): () => void {
    this.scope.assertUsable();
    const query = this.queries[id];
    const observer = new QueryObserver<CachedMetadata<Id>>(this.scope.client, {
      ...query,
      enabled: false,
    });
    const emit = (result = observer.getCurrentResult()): void => {
      if (!this.scope.isDisposed()) listener(query.resource(result.data?.value));
    };
    observer.subscribe((result) => {
      if (!result.isFetching) emit(result);
    });
    emit();
    return this.scope.trackObserver(() => {
      observer.destroy();
    });
  }

  modelsResourceSnapshot(modelProvider?: string): SharedServerMetadataResourceFor<"models"> {
    const queryKey = modelQueryKey(modelProvider);
    const data = this.scope.isDisposed() ? undefined : this.scope.client.getQueryData<CachedMetadata<"models">>(queryKey);
    return { id: "models", value: data?.value, probe: this.metadataProbe("models", queryKey) };
  }

  observeModelsResource(
    listener: (resource: SharedServerMetadataResourceFor<"models">) => void,
    readProvider: () => string | undefined,
    subscribeProvider: (listener: () => void) => () => void,
  ): () => void {
    this.scope.assertUsable();
    let provider = readProvider();
    const options = (): QueryObserverOptions<CachedMetadata<"models">> => ({
      ...this.modelsQuery(provider),
      enabled: provider !== undefined,
      notifyOnChangeProps: ["data", "error", "dataUpdatedAt", "errorUpdatedAt"],
    });
    const observer = new QueryObserver(this.scope.client, options());
    const emit = () => {
      if (!this.scope.isDisposed()) listener(this.modelsResourceSnapshot(readProvider()));
    };
    const stopProvider = subscribeProvider(() => {
      const next = readProvider();
      if (provider === next) return;
      provider = next;
      observer.setOptions(options());
    });
    observer.subscribe(emit);
    emit();
    return this.scope.trackObserver(() => {
      stopProvider();
      observer.destroy();
    });
  }

  watchModels(changed: () => void): ResultObservation<readonly ModelMetadata[]> {
    return this.scope.watchResult(this.queries["models"], (data) => data.value, changed);
  }

  watchHooks(changed: () => void): ResultObservation<HookCatalog> {
    return this.scope.watchResult(this.hooksQueryOptions, (catalog) => catalog, changed);
  }

  async ensureAppServerMetadata(): Promise<void> {
    this.scope.assertUsable();
    const { runtimeConfig, ...optional } = this.queries;
    const [runtime] = await Promise.allSettled([
      this.scope.client.query(runtimeConfig),
      ...Object.values(optional).map((query) => this.scope.client.query<unknown>(query)),
    ]);
    if (runtime.status === "rejected") throw runtime.reason;
  }

  async refreshAppServerMetadata(): Promise<void> {
    this.scope.assertUsable();
    await this.scope.client.invalidateQueries({ queryKey: METADATA_QUERY_KEY, refetchType: "none" });
    await this.ensureAppServerMetadata();
  }

  handleSkillsChanged(): void {
    this.revalidateUsedResource(this.queries["skills"]);
  }

  handleRateLimitsUpdated(): void {
    this.revalidateUsedResource(this.queries["rateLimits"]);
  }

  async fetchModels(modelProvider?: string): Promise<readonly ModelMetadata[]> {
    this.scope.assertUsable();
    const data = await this.scope.client.query(this.modelsQuery(modelProvider));
    return data.value;
  }

  async refreshModels(modelProvider?: string): Promise<readonly ModelMetadata[]> {
    await this.scope.client.invalidateQueries({ queryKey: modelQueryKey(modelProvider), exact: true, refetchType: "none" });
    return this.fetchModels(modelProvider);
  }

  async refreshHooks(): Promise<void> {
    await this.scope.client.invalidateQueries({ queryKey: HOOKS_QUERY_KEY, exact: true, refetchType: "none" });
    this.scope.assertUsable();
    await this.scope.client.query(this.hooksQueryOptions);
  }

  trustHook(hook: HookItem): Promise<void> {
    return this.mutateHook(hook, trustHookItem);
  }

  setHookEnabled(hook: HookItem, enabled: boolean): Promise<void> {
    return this.mutateHook(hook, (client, item) => setHookItemEnabled(client, item, enabled));
  }

  private createMetadataQueries(): MetadataQueries {
    return {
      runtimeConfig: {
        queryKey: RUNTIME_CONFIG_QUERY_KEY,
        queryFn: () =>
          this.scope.runWithClient(async (client) => {
            const [config, allowedApprovalsReviewers] = await Promise.all([
              readEffectiveConfig(client, this.scope.context.vaultPath),
              readAllowedApprovalsReviewers(client),
            ]);
            return {
              value: {
                ...runtimeConfigSnapshotFromAppServerConfig(config),
                ...(allowedApprovalsReviewers === undefined ? {} : { allowedApprovalsReviewers }),
              },
            };
          }),
        resource: (value) => ({ id: "runtimeConfig", value }),
      },
      skills: this.diagnosticQuery("skills", SKILLS_QUERY_KEY, async (client) => {
        const catalog = await listSkillCatalog(client, this.scope.context.vaultPath);
        return { value: catalog.skills, summary: `${String(catalog.totalCount)} skills` };
      }),
      permissionProfiles: this.diagnosticQuery("permissionProfiles", PERMISSION_PROFILES_QUERY_KEY, async (client) => {
        const profiles = await listPermissionProfiles(client, this.scope.context.vaultPath);
        return { value: profiles, summary: `${String(profiles.length)} profiles` };
      }),
      rateLimits: this.diagnosticQuery("rateLimits", RATE_LIMITS_QUERY_KEY, async (client) => {
        const response = await readAccountRateLimits(client);
        return {
          value: rateLimitSnapshotFromAccountRateLimitsResponse(response),
          summary: accountRateLimitsSummaryFromResponse(response),
        };
      }),
      models: this.modelsQuery(),
    };
  }

  private modelsQuery(modelProvider?: string) {
    return this.diagnosticQuery("models", modelQueryKey(modelProvider), async (client) => {
      const models = await listModelMetadata(client, modelProvider);
      return { value: models, summary: `${String(models.length)} models` };
    });
  }

  private diagnosticQuery<Id extends DiagnosticProbeId>(
    id: Id,
    queryKey: readonly unknown[],
    read: (client: AppServerRequestClient) => Promise<MetadataResourceData<MetadataValues[Id]>>,
  ) {
    return {
      queryKey,
      queryFn: () => this.scope.runWithClient(read),
      resource: (value: MetadataValues[Id] | undefined) => ({ id, value, probe: this.metadataProbe(id, queryKey) }),
    };
  }

  private revalidateUsedResource(queryOptions: AppServerQueryOptions<unknown>): void {
    if (this.scope.isDisposed()) return;
    if (!this.scope.client.getQueryState(queryOptions.queryKey)) return;
    void (async () => {
      await this.scope.client.cancelQueries({ queryKey: queryOptions.queryKey, exact: true });
      await this.scope.client.invalidateQueries({ queryKey: queryOptions.queryKey, exact: true, refetchType: "none" });
      if (this.scope.isDisposed()) return;
      await this.scope.client.query(queryOptions);
    })().catch(() => undefined);
  }

  private metadataProbe(resource: DiagnosticProbeId, key = this.queries[resource].queryKey): DiagnosticProbeResult {
    if (this.scope.isDisposed()) return createMetadataResourceDiagnostics().probes[resource];
    const state = this.scope.client.getQueryState<MetadataResourceData<unknown>>(key);
    if (state?.status === "error") return diagnosticProbeError(state.error, state.errorUpdatedAt);
    if (state?.data) return diagnosticProbeOk(state.data.summary, state.dataUpdatedAt);
    return createMetadataResourceDiagnostics().probes[resource];
  }

  private mutateHook(hook: HookItem, mutation: (client: AppServerRequestClient, hook: HookItem) => Promise<void>): Promise<void> {
    this.scope.assertUsable();
    return this.scope.runWithClient(async (client) => {
      await mutation(client, hook);
      await this.scope.client.invalidateQueries({ queryKey: HOOKS_QUERY_KEY, exact: true, refetchType: "none" });
      await this.scope.client
        .query({
          ...this.hooksQueryOptions,
          queryFn: () => listHookCatalog(client, this.scope.context.vaultPath),
        })
        .catch(() => undefined);
    });
  }
}

function modelQueryKey(provider?: string): readonly string[] {
  return provider === undefined ? MODELS_QUERY_KEY : [...MODELS_QUERY_KEY, provider];
}
