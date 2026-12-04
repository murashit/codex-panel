import { computed, type ReadonlySignal, signal } from "@preact/signals";
import { Notice } from "obsidian";
import { errorMessage } from "../../../domain/text/error-message";
import { EMPTY_THREAD_ACTIVITY, type ThreadListActivity } from "../../../domain/threads/activity";
import type { Thread } from "../../../domain/threads/model";
import { DeferredTask } from "../../../shared/async/deferred-task";
import type { ObservedPaginatedResult } from "../../../shared/async/observed-result";
import { OwnerLifetime } from "../../../shared/async/owner-lifetime";
import type { ThreadCatalogPaginatedActiveReader, ThreadCatalogPublication } from "../catalog/thread-catalog";
import { archiveFailureMessage, notifyArchiveExport } from "../ui/archive-feedback.obsidian";
import { createThreadRenameEditor, type ThreadRenameEditor } from "../ui/thread-rename-editor";
import type { ThreadTitlePort } from "../workflows/ports";
import type { ThreadMutationCommands } from "../workflows/thread-mutation-commands";
import { isThreadsArchiveConfirmPointer, renderThreadsViewShell, type ThreadsViewShellActions, unmountThreadsViewShell } from "./shell.dom";
import { threadRows } from "./state";
export interface ThreadsViewHost {
  readonly threadActivity: ReadonlySignal<ThreadListActivity>;
  readonly settings: () => { readonly archiveExportEnabled: boolean };
  readonly threadCatalog: ThreadsViewThreadCatalog;
  readonly threadMutations: ThreadMutationCommands;
  readonly threadTitlePort: ThreadTitlePort;
  openNewPanel(): Promise<unknown>;
  openThreadInAvailableView(threadId: string): Promise<void>;
}

type ThreadsViewThreadCatalog = Pick<ThreadCatalogPaginatedActiveReader, "refreshActiveThreads" | "loadMoreActiveThreads"> &
  Pick<ThreadCatalogPublication, "visibleThreadId"> & {
    watchActiveThreads(changed: () => void): { read(): ObservedPaginatedResult<readonly Thread[]>; close(): void };
  };

export interface ThreadsViewSessionEnvironment {
  root: HTMLElement;
  host: ThreadsViewHost;
  registerPointerDown(handler: (event: PointerEvent) => void): void;
  viewWindow(): Window | null;
}

export class ThreadsViewSession {
  private readonly lifetime = new OwnerLifetime();
  private readonly renameEditor: ThreadRenameEditor;
  private readonly listing = signal<{ catalog: ObservedPaginatedResult<readonly Thread[]> | null; activity: ThreadListActivity }>({
    catalog: null,
    activity: EMPTY_THREAD_ACTIVITY,
  });
  private stopRendering: (() => void) | undefined;
  private readonly activityPublication = new DeferredTask(() => this.viewWindow(), 0);
  private readonly archiveExport = computed(() => this.host.settings().archiveExportEnabled);
  private stopObservingActivity: (() => void) | null = null;
  private observation: ReturnType<ThreadsViewThreadCatalog["watchActiveThreads"]> | null = null;
  private readonly archiveConfirmThreadId = signal<string | null>(null);

  constructor(private readonly environment: ThreadsViewSessionEnvironment) {
    this.renameEditor = createThreadRenameEditor({
      threadById: (id) => this.observation?.read().value?.find((thread) => thread.id === id),
      ...this.host.threadTitlePort,
      renameThread: this.host.threadMutations.renameThread,
      reportError: (error) => {
        this.noticeError(error);
      },
    });
  }

  open(): void {
    this.lifetime.activate();
    this.environment.registerPointerDown((event) => {
      this.cancelArchiveConfirmOnOutsidePointer(event);
    });
    const publish = () => {
      if (this.observation) this.listing.value = { catalog: this.observation.read(), activity: this.host.threadActivity.peek() };
    };
    this.stopObservingActivity = this.host.threadActivity.subscribe(() => {
      // A replacement can commit its catalog facts after publishing panel activity in the same turn.
      if (this.observation) this.activityPublication.schedule(publish);
    });
    this.observation = this.host.threadCatalog.watchActiveThreads(publish);
    publish();
    this.mount();
    void this.refresh();
  }

  close(): void {
    this.stopRendering?.();
    this.lifetime.dispose();
    this.renameEditor.invalidate();
    this.activityPublication.clear();
    this.stopObservingActivity?.();
    this.stopObservingActivity = null;
    this.observation?.close();
    this.observation = null;
    unmountThreadsViewShell(this.environment.root);
  }

  async refresh(): Promise<void> {
    const lifetime = this.lifetime.signal();
    if (!this.lifetime.isCurrent(lifetime)) return;
    try {
      await this.host.threadCatalog.refreshActiveThreads();
    } catch (error) {
      if (this.lifetime.isCurrent(lifetime) && this.observation?.read().value) this.noticeError(error);
    }
  }

  private loadMore(): void {
    const result = this.observation?.read();
    if (result?.hasMore && !result.isFetching) void this.runAction(() => this.host.threadCatalog.loadMoreActiveThreads());
  }

  private get host(): ThreadsViewHost {
    return this.environment.host;
  }

  private mount(): void {
    const model = computed(() => {
      const drafts = this.renameEditor.drafts.value;
      const { catalog: result, activity } = this.listing.value;
      if (!result) return { status: null, loading: false, rows: [] };
      const threads = result.value ?? [];
      const initialError = result.value === null ? result.error : null;
      return {
        status: initialError
          ? { kind: "error" as const, message: initialError.message }
          : result.value === null && result.isFetching
            ? { kind: "loading" as const, message: "Loading threads..." }
            : null,
        loading: result.isFetchingNextPage,
        fetching: result.isFetching,
        hasMore: result.hasMore,
        rows: threadRows(
          threads,
          activity,
          (id) => drafts.get(id),
          this.archiveConfirmThreadId.value,
          this.archiveExport.value,
          (id) => this.host.threadCatalog.visibleThreadId(threads, id),
        ),
      };
    });
    const actions: ThreadsViewShellActions = {
      refresh: () => void this.refresh(),
      loadMore: () => {
        this.loadMore();
      },
      openNewPanel: () => void this.runAction(() => this.host.openNewPanel()),
      openThread: (threadId) => {
        this.archiveConfirmThreadId.value = null;
        void this.runAction(() => this.host.openThreadInAvailableView(threadId));
      },
      startRename: (threadId) => {
        this.archiveConfirmThreadId.value = null;
        this.renameEditor.start(threadId);
      },
      rename: this.renameEditor,
      setThreadPinned: (threadId, isPinned) => void this.runAction(() => this.host.threadMutations.setThreadPinned(threadId, isPinned)),
      startArchive: (threadId) => {
        this.archiveConfirmThreadId.value = threadId;
      },
      archiveThread: (threadId, saveMarkdown) => void this.archiveThread(threadId, saveMarkdown),
    };
    this.stopRendering = model.subscribe((value) => {
      renderThreadsViewShell(this.environment.root, value, actions);
    });
  }

  private async runAction<T>(operation: () => Promise<T>, onSuccess?: (result: T) => void): Promise<void> {
    const lifetime = this.lifetime.signal();
    if (!this.lifetime.isCurrent(lifetime)) return;
    try {
      const result = await operation();
      if (this.lifetime.isCurrent(lifetime)) onSuccess?.(result);
    } catch (error) {
      if (this.lifetime.isCurrent(lifetime)) this.noticeError(error);
    }
  }

  private cancelArchiveConfirmOnOutsidePointer(event: PointerEvent): void {
    if (!this.archiveConfirmThreadId.value) return;
    if (isThreadsArchiveConfirmPointer(event, this.environment.root, this.viewWindow())) return;
    this.archiveConfirmThreadId.value = null;
  }

  applyThreadUnavailable(threadId: string): void {
    if (this.archiveConfirmThreadId.value === threadId) this.archiveConfirmThreadId.value = null;
    this.renameEditor.invalidate(threadId);
  }

  private archiveThread(threadId: string, saveMarkdown: boolean): Promise<void> {
    return this.runAction(
      () => this.host.threadMutations.archiveThread(threadId, { saveMarkdown }),
      (result) => {
        notifyArchiveExport(result);
        if (result.kind !== "archived") new Notice(archiveFailureMessage(result));
      },
    );
  }

  private noticeError(error: unknown): void {
    new Notice(errorMessage(error));
  }

  private viewWindow(): Window {
    return this.environment.viewWindow() ?? window;
  }
}
