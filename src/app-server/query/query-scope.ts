import { QueryClient, QueryObserver } from "@tanstack/query-core";
import type { AppServerExecutionContext } from "../../domain/runtime/execution-context";
import type { ResultObservation } from "../../shared/async/observed-result";
import type { AppServerClient } from "../connection/client";
import type { AppServerClientAccess } from "../connection/client-access";

export interface AppServerQueryOptions<T> {
  readonly queryKey: readonly unknown[];
  readonly queryFn: (context: { signal: AbortSignal }) => Promise<T>;
  readonly staleTime?: number;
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
    for (const unsubscribe of [...this.observerUnsubscribes]) unsubscribe();
    this.observerUnsubscribes.clear();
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

  watchResult<TQuery, TValue>(
    queryOptions: AppServerQueryOptions<TQuery>,
    project: (value: TQuery) => TValue,
    changed: () => void,
  ): ResultObservation<TValue> {
    this.assertUsable();
    const observer = new QueryObserver<TQuery, Error, TValue>(this.client, {
      ...queryOptions,
      enabled: false,
      select: project,
    });
    let closedResult: ReturnType<typeof observer.getCurrentResult> | undefined;
    observer.subscribe(() => {
      if (!this.disposed) changed();
    });
    return {
      read: () => {
        const result = closedResult ?? observer.getCurrentResult();
        return { value: result.data ?? null, error: result.error instanceof Error ? result.error : null, isFetching: result.isFetching };
      },
      close: this.trackObserver(() => {
        closedResult = observer.getCurrentResult();
        observer.destroy();
      }),
    };
  }
}

function createAppServerQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: Number.POSITIVE_INFINITY,
        networkMode: "always",
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
  });
}
