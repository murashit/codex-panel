import { batch, computed, signal } from "@preact/signals";
import { Notice } from "obsidian";
import { errorMessage } from "../../domain/text/error-message";
import { EMPTY_THREAD_ACTIVITY, type ObserveThreadListActivity } from "../../domain/threads/activity";
import type { Thread } from "../../domain/threads/model";
import { threadRenameDraftTitle } from "../../domain/threads/title";
import { DeferredTask } from "../../shared/async/deferred-task";
import type { ObservedPaginatedResult } from "../../shared/async/observed-result";
import { OwnerLifetime } from "../../shared/async/owner-lifetime";
import type { ThreadCatalogPaginatedActiveReader, ThreadCatalogPublication } from "../threads/catalog/thread-catalog";
import { createThreadRenameEditor, type ThreadRenameEditor } from "../threads/ui/thread-rename-editor";
import type { ThreadTitlePort } from "../threads/workflows/ports";
import type { ThreadMutationCommands } from "../threads/workflows/thread-mutation-commands";
import { isThreadsArchiveConfirmPointer, renderThreadsViewShell, type ThreadsViewShellActions, unmountThreadsViewShell } from "./shell.dom";
import { threadRows } from "./state";
export interface ThreadsViewHost {
  readonly observeThreadListActivity: ObserveThreadListActivity;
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
  private readonly mutations: ThreadMutationCommands;
  private readonly renameEditor: ThreadRenameEditor;
  private readonly catalog = signal<ObservedPaginatedResult<readonly Thread[]> | null>(null);
  private stopRendering: (() => void) | undefined;
  private readonly activityPublication = new DeferredTask(() => this.viewWindow(), 0);
  private readonly archiveExport = signal(false);
  private readonly activity = signal(EMPTY_THREAD_ACTIVITY);
  private stopObservingActivity: (() => void) | null = null;
  private observation: ReturnType<ThreadsViewThreadCatalog["watchActiveThreads"]> | null = null;
  private readonly archiveConfirmThreadId = signal<string | null>(null);

  constructor(private readonly environment: ThreadsViewSessionEnvironment) {
    this.mutations = this.host.threadMutations;
    this.renameEditor = createThreadRenameEditor({
      initialDraft: (threadId) => {
        const thread = this.observation?.read().value?.find((item) => item.id === threadId);
        return thread ? threadRenameDraftTitle(thread) : null;
      },
      renameThread: (threadId, value, shouldStart) => this.mutations.renameThread(threadId, value, { shouldStart }),
      resolveTitleContext: (threadId) => this.host.threadTitlePort.persistedContext(threadId),
      generateTitle: (context, signal) => this.host.threadTitlePort.generateTitle(context, signal),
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
    let latestActivity = EMPTY_THREAD_ACTIVITY;
    this.stopObservingActivity = this.host.observeThreadListActivity((activity) => {
      latestActivity = activity;
      if (!this.observation) {
        this.activity.value = activity;
        return;
      }
      // A replacement can commit its catalog facts after publishing panel activity in the same turn.
      this.activityPublication.schedule(() => {
        batch(() => {
          this.activity.value = latestActivity;
          this.catalog.value = this.observation?.read() ?? null;
        });
      });
    });
    this.observation = this.host.threadCatalog.watchActiveThreads(() => {
      this.catalog.value = this.observation?.read() ?? null;
    });
    this.catalog.value = this.observation.read();
    this.refreshSettings();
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

  async loadMore(): Promise<void> {
    const lifetime = this.lifetime.signal();
    const result = this.observation?.read();
    if (!this.lifetime.isCurrent(lifetime) || !result?.hasMore || result.isFetching) return;
    try {
      await this.host.threadCatalog.loadMoreActiveThreads();
    } catch (error) {
      if (!this.lifetime.isCurrent(lifetime)) return;
      this.noticeError(error);
    }
  }

  refreshSettings(): void {
    this.archiveExport.value = this.host.settings().archiveExportEnabled;
  }

  private get host(): ThreadsViewHost {
    return this.environment.host;
  }

  private mount(): void {
    const model = computed(() => {
      const drafts = this.renameEditor.drafts.value;
      const result = this.catalog.value;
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
          this.activity.value,
          (id) => drafts.get(id),
          this.archiveConfirmThreadId.value,
          this.archiveExport.value,
          (id) => this.host.threadCatalog.visibleThreadId(threads, id),
        ),
      };
    });
    const actions: ThreadsViewShellActions = {
      refresh: () => void this.refresh(),
      loadMore: () => void this.loadMore(),
      openNewPanel: () => void this.openNewPanel(),
      openThread: (threadId) => void this.openThread(threadId),
      startRename: (threadId) => {
        this.archiveConfirmThreadId.value = null;
        this.renameEditor.start(threadId);
      },
      updateRename: (threadId, value) => {
        this.renameEditor.updateDraft(threadId, value);
      },
      saveRename: (threadId, value) => void this.renameEditor.save(threadId, value),
      cancelRename: (threadId) => {
        this.renameEditor.cancel(threadId);
      },
      cancelAutoName: (threadId) => {
        this.renameEditor.cancelAutoName(threadId);
      },
      autoNameThread: (threadId) => void this.renameEditor.autoNameDraft(threadId),
      setThreadPinned: (threadId, isPinned) => void this.setThreadPinned(threadId, isPinned),
      startArchive: (threadId) => {
        this.startArchive(threadId);
      },
      archiveThread: (threadId, saveMarkdown) => void this.archiveThread(threadId, saveMarkdown),
    };
    this.stopRendering = model.subscribe((value) => {
      renderThreadsViewShell(this.environment.root, value, actions);
    });
  }

  private async openThread(threadId: string): Promise<void> {
    this.archiveConfirmThreadId.value = null;
    await this.navigate(() => this.host.openThreadInAvailableView(threadId));
  }

  private async openNewPanel(): Promise<void> {
    await this.navigate(() => this.host.openNewPanel());
  }

  private async navigate(operation: () => Promise<unknown>): Promise<void> {
    const lifetime = this.lifetime.signal();
    if (!this.lifetime.isCurrent(lifetime)) return;
    try {
      await operation();
    } catch (error) {
      if (this.lifetime.isCurrent(lifetime)) this.noticeError(error);
    }
  }

  private startArchive(threadId: string): void {
    this.archiveConfirmThreadId.value = threadId;
  }

  private async setThreadPinned(threadId: string, isPinned: boolean): Promise<void> {
    const viewLifetime = this.lifetime.signal();
    try {
      await this.mutations.setThreadPinned(threadId, isPinned);
    } catch (error) {
      if (!this.lifetime.isCurrent(viewLifetime)) return;
      this.noticeError(error);
    }
  }

  private cancelArchiveConfirmOnOutsidePointer(event: PointerEvent): void {
    if (!this.archiveConfirmThreadId.value) return;
    if (isThreadsArchiveConfirmPointer(event, this.environment.root, this.viewWindow())) return;
    this.archiveConfirmThreadId.value = null;
  }

  private async archiveThread(threadId: string, saveMarkdown: boolean): Promise<void> {
    const viewLifetime = this.lifetime.signal();
    try {
      const result = await this.mutations.archiveThread(threadId, {
        saveMarkdown,
      });
      if (!this.lifetime.isCurrent(viewLifetime)) return;
      if (result.exportedPath) new Notice(`Saved thread to ${result.exportedPath}.`);
      if (result.kind !== "archived") {
        new Notice(result.kind === "blocked" ? "Finish or interrupt the thread before archiving it." : result.message);
        return;
      }
      if (this.archiveConfirmThreadId.value === threadId) this.archiveConfirmThreadId.value = null;
      this.renameEditor.invalidate(threadId);
    } catch (error) {
      if (!this.lifetime.isCurrent(viewLifetime)) return;
      this.noticeError(error);
    }
  }

  private noticeError(error: unknown): void {
    new Notice(errorMessage(error));
  }

  private viewWindow(): Window {
    return this.environment.viewWindow() ?? window;
  }
}
