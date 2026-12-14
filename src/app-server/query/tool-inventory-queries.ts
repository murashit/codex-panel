import { type Query, QueryObserver } from "@tanstack/query-core";
import { shortDiagnosticErrorMessage } from "../../domain/runtime/diagnostics";
import {
  type McpServerAuthenticationIssue,
  type McpServerDiagnostic,
  type McpServerRegistration,
  type McpServerStartupStatus,
  type McpServerStatusSummary,
  mcpServerRegistrationKey,
  type ToolInventoryPlugin,
  type ToolInventorySnapshot,
} from "../../domain/runtime/tool-inventory";
import { readInstalledPluginInventory, readMcpServerInventory } from "../services/tool-inventory";
import type { AppServerQueryOptions, AppServerQueryScope } from "./query-scope";

const INSTALLED_PLUGINS_QUERY_KEY = ["tools", "plugins"] as const;
type McpStartupDiagnostics = ReadonlyMap<string, McpServerDiagnostic>;

export class AppServerToolInventoryQueries {
  private readonly pluginsQueryOptions: AppServerQueryOptions<readonly ToolInventoryPlugin[]>;
  private readonly invalidatedReads = new WeakSet<Query>();

  constructor(private readonly scope: AppServerQueryScope) {
    this.pluginsQueryOptions = {
      queryKey: INSTALLED_PLUGINS_QUERY_KEY,
      queryFn: ({ signal }) =>
        this.scope.runWithClient((client) => readInstalledPluginInventory(client, this.scope.context.vaultPath, signal)),
    };
  }

  snapshot(threadId: string | null): ToolInventorySnapshot | null {
    if (this.scope.isDisposed()) return null;
    const plugins = this.scope.client.getQueryState<readonly ToolInventoryPlugin[]>(INSTALLED_PLUGINS_QUERY_KEY);
    const mcp = this.scope.client.getQueryState<readonly McpServerStatusSummary[]>(mcpServersQueryKey(threadId));
    const globalDiagnostics = this.mcpStartupDiagnostics(null);
    const scopedDiagnostics = threadId === null ? undefined : this.mcpStartupDiagnostics(threadId);
    const diagnostics = new Map([...(globalDiagnostics ?? []), ...(scopedDiagnostics ?? [])]);
    if (!plugins && !mcp && diagnostics.size === 0) return null;
    return {
      plugins: plugins?.data ?? null,
      pluginsError: queryErrorMessage(plugins?.error),
      mcpServers: mcp?.data ?? null,
      mcpDiagnostics: [...diagnostics.values()].sort((a, b) => a.name.localeCompare(b.name)),
      mcpError: queryErrorMessage(mcp?.error),
    };
  }

  observe(threadId: string | null, listener: (snapshot: ToolInventorySnapshot | null) => void): () => void {
    this.scope.assertUsable();
    const observers = [
      new QueryObserver(this.scope.client, this.pluginsQueryOptions),
      new QueryObserver(this.scope.client, this.mcpServersQueryOptions(threadId)),
      new QueryObserver(this.scope.client, { queryKey: mcpStartupDiagnosticsQueryKey(null), enabled: false }),
      ...(threadId === null
        ? []
        : [new QueryObserver(this.scope.client, { queryKey: mcpStartupDiagnosticsQueryKey(threadId), enabled: false })]),
    ];
    const emit = (): void => {
      listener(this.snapshot(threadId));
    };
    const unsubscribes = observers.map((observer) => observer.subscribe(emit));
    emit();
    return this.scope.trackObserver(() => {
      for (const unsubscribe of unsubscribes) unsubscribe();
    });
  }

  observeMcpRegistrations(threadId: string, listener: (registrations: readonly McpServerRegistration[] | null) => void): () => void {
    this.scope.assertUsable();
    const observer = new QueryObserver(this.scope.client, { ...this.mcpServersQueryOptions(threadId), refetchOnMount: "always" });
    const emit = (): void => {
      const result = observer.getCurrentResult();
      listener(result.isSuccess && !result.isFetching && !result.isStale ? result.data : null);
    };
    const unsubscribe = observer.subscribe(emit);
    emit();
    return this.scope.trackObserver(unsubscribe);
  }

  async ensure(threadId: string | null): Promise<ToolInventorySnapshot> {
    this.scope.assertUsable();
    const mcp = this.mcpServersQueryOptions(threadId);
    const observer = new QueryObserver(this.scope.client, { ...mcp, enabled: false });
    const release = this.scope.trackObserver(observer.subscribe(() => {}));
    try {
      await Promise.allSettled([this.scope.client.query(this.pluginsQueryOptions), this.scope.client.query(mcp)]);
      this.scope.assertUsable();
      return this.snapshot(threadId) ?? emptyToolInventorySnapshot();
    } finally {
      release();
    }
  }

  async refresh(threadId: string | null): Promise<ToolInventorySnapshot> {
    this.scope.assertUsable();
    await Promise.all([
      this.scope.client.invalidateQueries({ queryKey: INSTALLED_PLUGINS_QUERY_KEY, exact: true, refetchType: "none" }),
      this.scope.client.invalidateQueries({ queryKey: mcpServersQueryKey(threadId), exact: true, refetchType: "none" }),
    ]);
    return this.ensure(threadId);
  }

  handleAppListUpdated(): void {
    this.revalidateMcpServers();
  }

  handleMcpOauthLoginCompleted(threadId: string | null): void {
    this.revalidateMcpServers(threadId);
  }

  handleMcpStartupStatusUpdated(input: {
    threadId: string | null;
    name: string;
    environmentId: string | null;
    status: McpServerStartupStatus;
    error: string | null;
    failureReason: McpServerAuthenticationIssue | null;
  }): void {
    if (this.scope.isDisposed() || input.name.length === 0) return;
    const diagnostic: McpServerDiagnostic = {
      name: input.name,
      environmentId: input.environmentId,
      connectionStatus: input.status === "ready" ? "connected" : input.status,
      message: input.error,
      authenticationIssue: input.failureReason,
    };
    const key = mcpStartupDiagnosticsQueryKey(input.threadId);
    const previous = this.mcpStartupDiagnostics(input.threadId);
    const records = new Map(previous);
    records.set(mcpServerRegistrationKey(diagnostic), diagnostic);
    if (input.threadId !== null && !hasIssue(previous) && hasIssue(records)) {
      const observer = new QueryObserver<McpStartupDiagnostics>(this.scope.client, { queryKey: key, enabled: false });
      const release = this.scope.trackObserver(
        observer.subscribe(({ data }) => {
          if (!hasIssue(data)) release();
        }),
      );
    }
    this.scope.client.setQueryData(key, records);
  }

  private revalidateMcpServers(threadId?: string | null): void {
    if (this.scope.isDisposed()) return;
    const client = this.scope.client;
    const filters = {
      queryKey: ["thread-resource"],
      predicate: ({ queryKey }: Query) => queryKey[2] === "mcp-servers" && (threadId === undefined || queryKey[1] === threadId),
    };
    for (const query of client.getQueryCache().findAll(filters)) this.invalidatedReads.add(query);
    void client.invalidateQueries(filters);
  }

  private mcpServersQueryOptions(threadId: string | null): AppServerQueryOptions<readonly McpServerStatusSummary[]> {
    return {
      queryKey: mcpServersQueryKey(threadId),
      queryFn: async ({ signal }) => {
        const query = this.scope.client.getQueryCache().find({ queryKey: mcpServersQueryKey(threadId) });
        for (;;) {
          signal.throwIfAborted();
          if (query) this.invalidatedReads.delete(query);
          const startup = this.mcpStartupDiagnostics(threadId);
          const inventory = await this.scope.runWithClient((client) => readMcpServerInventory(client, threadId, signal));
          signal.throwIfAborted();
          if (query && this.invalidatedReads.has(query)) continue;
          if (startup?.size && startup === this.mcpStartupDiagnostics(threadId)) {
            this.scope.client.setQueryData(mcpStartupDiagnosticsQueryKey(threadId), new Map());
          }
          return inventory;
        }
      },
    };
  }

  private mcpStartupDiagnostics(threadId: string | null): McpStartupDiagnostics | undefined {
    return this.scope.client.getQueryData<McpStartupDiagnostics>(mcpStartupDiagnosticsQueryKey(threadId));
  }
}

function hasIssue(records: McpStartupDiagnostics | undefined) {
  return records && [...records.values()].some((record) => record.connectionStatus !== "connected");
}

function mcpServersQueryKey(threadId: string | null) {
  return ["thread-resource", threadId, "mcp-servers"] as const;
}

function mcpStartupDiagnosticsQueryKey(threadId: string | null) {
  return ["thread-resource", threadId, "mcp-startup-diagnostics"] as const;
}

function queryErrorMessage(error: unknown): string | null {
  return error ? shortDiagnosticErrorMessage(error) : null;
}

function emptyToolInventorySnapshot(): ToolInventorySnapshot {
  return {
    plugins: null,
    pluginsError: null,
    mcpServers: null,
    mcpDiagnostics: [],
    mcpError: null,
  };
}
