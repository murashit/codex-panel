import { type Query, QueryClient, QueryObserver, type QueryObserverOptions } from "@tanstack/query-core";
import type { AppServerExecutionContext } from "../../domain/runtime/execution-context";
import type { ResultListener } from "../../shared/async/observed-result";
import type { AppServerClient, AppServerClientAccess } from "../connection/client";

export interface AppServerQueryOptions<T> {
  readonly queryKey: readonly unknown[];
  readonly queryFn: (context: { signal: AbortSignal }) => Promise<T>;
}

export class AppServerQueryScope {
  readonly context: Readonly<AppServerExecutionContext>;
  readonly client: QueryClient;
  private readonly observerUnsubscribes = new Set<() => void>();
  private disposed = false;

  constructor(
    context: AppServerExecutionContext,
    private readonly clientAccess: AppServerClientAccess,
  ) {
    this.context = Object.freeze({ ...context });
    this.client = createAppServerQueryClient();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsubscribe of this.observerUnsubscribes) unsubscribe();
    this.client.clear();
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  invalidate(): void {
    if (this.disposed) return;
    void this.client.cancelQueries();
    void this.client.invalidateQueries({ refetchType: "none" });
  }

  assertUsable(): void {
    if (this.disposed) throw new Error("Codex execution runtime is no longer active.");
  }

  runWithClient<T>(operation: (client: AppServerClient) => Promise<T>): Promise<T> {
    this.assertUsable();
    return this.clientAccess.withClient(operation);
  }

  trackObserver(unsubscribe: () => void): () => void {
    if (this.disposed) {
      unsubscribe();
      return () => undefined;
    }
    const trackedUnsubscribe = (): void => {
      if (!this.observerUnsubscribes.delete(trackedUnsubscribe)) return;
      unsubscribe();
    };
    this.observerUnsubscribes.add(trackedUnsubscribe);
    return trackedUnsubscribe;
  }

  observe<T>(
    observer: { subscribe(listener: (result: T) => void): () => void; getCurrentResult(): T },
    publish: (result: T, initial: boolean) => void,
  ): () => void {
    let ready = false;
    const stop = this.trackObserver(
      observer.subscribe((result) => {
        if (ready && !this.disposed) publish(result, false);
      }),
    );
    ready = true;
    try {
      if (!this.disposed) publish(observer.getCurrentResult(), true);
      return stop;
    } catch (error) {
      stop();
      throw error;
    }
  }

  watchResult<TQuery, TValue = TQuery>(
    queryOptions: QueryObserverOptions<TQuery, Error, TValue>,
    changed: ResultListener<TValue>,
  ): () => void {
    this.assertUsable();
    const observer = new QueryObserver(this.client, { ...queryOptions, enabled: false });
    return this.observe(observer, (result) => {
      changed({ value: result.data ?? null, error: result.error instanceof Error ? result.error : null, isFetching: result.isFetching });
    });
  }
}

const MAX_IDLE_THREADS = 64;
const THREAD_GC_TIME = 30 * 60 * 1000;

function createAppServerQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: Number.POSITIVE_INFINITY,
        networkMode: "always",
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
  });
  retainThreadResources(client);
  return client;
}

function retainThreadResources(client: QueryClient): void {
  const idle = new Set<string>();
  const cache = client.getQueryCache();
  client.setQueryDefaults(["thread-resource"], { gcTime: THREAD_GC_TIME });
  client.setQueryDefaults(["thread-resource", null], { gcTime: Number.POSITIVE_INFINITY });
  cache.subscribe(({ query, type }: { query: Query; type: string }) => {
    if (type !== "updated" && type !== "observerAdded" && type !== "observerRemoved" && type !== "removed") return;
    const [group, id] = query.queryKey;
    if (group !== "thread-resource" || typeof id !== "string") return;
    const resources = cache.findAll({ queryKey: [group, id] });
    if (type === "removed" && resources.length) return;
    idle.delete(id);
    if (!resources.length || resources.some((entry) => entry.getObserversCount() || entry.state.fetchStatus !== "idle")) return;
    idle.add(id);
    if (idle.size > MAX_IDLE_THREADS) client.removeQueries({ queryKey: [group, idle.values().next().value] });
  });
}
