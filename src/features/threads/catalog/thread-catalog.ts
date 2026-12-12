import type { BeginThreadReplacement } from "../../../domain/threads/catalog";
import type { Thread } from "../../../domain/threads/model";
import type { ObservedPaginatedResultListener, ResultListener } from "../../../shared/async/observed-result";

type ActiveThreadListObserver = ObservedPaginatedResultListener<readonly Thread[]>;

/** Active rows are unique and ordered by pin status, then by most recent activity. */
export interface ThreadCatalogPaginatedActiveReader {
  activeThreadsSnapshot(): readonly Thread[] | null;
  recentActiveThreadsSnapshot(): readonly Thread[] | null;
  fetchActiveThreads(): Promise<readonly Thread[]>;
  refreshActiveThreads(): Promise<void>;
  observeActiveThreadsResult(observer: ActiveThreadListObserver): () => void;
  hasMoreActiveThreads(): boolean;
  loadMoreActiveThreads(): Promise<void>;
}

export interface ThreadCatalogSearchReader {
  watchActiveThreadSearch(changed: ResultListener<readonly Thread[]>): () => void;
  fetchActiveThreadSearch(): Promise<readonly Thread[]>;
}

export interface ThreadCatalogArchivedReader {
  archivedThreadsSnapshot(): readonly Thread[] | null;
  refreshArchivedThreads(): Promise<readonly Thread[]>;
  watchArchivedThreads(changed: ResultListener<readonly Thread[]>): () => void;
}

export interface ThreadCatalogPublication {
  readonly recordStartedThread: (thread: Thread) => void;
  beginReplacement: BeginThreadReplacement;
  visibleThreadId(visibleThreads: readonly Thread[], threadId: string | null): string | null;
  withResumePublication<T>(threadId: string, operation: (publish: (thread: Thread) => Thread | null) => Promise<T>): Promise<T>;
}
