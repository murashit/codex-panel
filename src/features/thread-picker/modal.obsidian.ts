import { type App, Notice, Platform, SuggestModal } from "obsidian";
import { errorMessage } from "../../domain/text/error-message";
import type { Thread } from "../../domain/threads/model";
import { threadSearchMatches } from "../../domain/threads/search";
import { threadDisplayTitle } from "../../domain/threads/title";
import type { ObservedResult } from "../../shared/async/observed-result";
import type { ThreadCatalogPaginatedActiveReader, ThreadCatalogSearchReader } from "../threads/catalog/thread-catalog";

export interface ThreadPickerHost {
  readonly app: App;
  readonly threadCatalog: Pick<
    ThreadCatalogPaginatedActiveReader,
    "recentActiveThreadsSnapshot" | "fetchActiveThreads" | "hasMoreActiveThreads" | "observeActiveThreadsResult"
  > &
    ThreadCatalogSearchReader;
  openThreadInCurrentView(threadId: string): Promise<void>;
  openThreadInAvailableView(threadId: string): Promise<void>;
}

export interface ThreadPickerController {
  close(): void;
}

export function openThreadPicker(host: ThreadPickerHost, onClosed: () => void) {
  const modal = new ThreadPickerModal(host, onClosed);
  void modal.start();
  return modal;
}

// A catalog update redraws native suggestions without requesting a search.
class CatalogUpdateEvent extends Event {}

class ThreadPickerModal extends SuggestModal<Thread> {
  private phase: "loading" | "open" | "closing" | "closed" = "loading";
  private stopRecent?: () => void;
  private stopSearch?: () => void;
  private search?: ObservedResult<readonly Thread[]>;

  constructor(
    private readonly host: ThreadPickerHost,
    private readonly onClosed: () => void,
  ) {
    super(host.app);
    this.setPlaceholder("Open Codex thread...");
    this.setInstructions([
      { command: "↵", purpose: "to open in current panel" },
      { command: Platform.isMacOS ? "⌘ ↵" : "Ctrl ↵", purpose: "to open in new panel" },
    ]);
  }

  async start(): Promise<void> {
    try {
      const threads = await this.initialThreads();
      if (this.phase !== "loading") return;
      if (!threads.length && !this.host.threadCatalog.hasMoreActiveThreads()) throw new Error("No Codex threads found.");
      this.phase = "open";
      this.open();
    } catch (error) {
      if (this.phase === "closed") return;
      new Notice(errorMessage(error));
      this.close();
    }
  }

  private async initialThreads(): Promise<readonly Thread[]> {
    const catalog = this.host.threadCatalog;
    return catalog.recentActiveThreadsSnapshot() ?? catalog.fetchActiveThreads();
  }

  override close(): void {
    if (this.phase === "loading") this.finishClose();
    else if (this.phase === "open") {
      this.phase = "closing";
      super.close();
    }
  }

  private finishClose(): void {
    if (this.phase === "closed") return;
    this.phase = "closed";
    this.onClosed();
  }

  override onOpen(): void {
    void super.onOpen();
    this.inputEl.addEventListener("keydown", this.handleInputKeydown, true);
    this.inputEl.addEventListener("input", this.handleSearchInput, true);
    this.stopRecent = this.host.threadCatalog.observeActiveThreadsResult(() => {
      if (!this.inputEl.value.trim()) this.inputEl.dispatchEvent(new CatalogUpdateEvent("input"));
    });
  }

  override onClose(): void {
    this.stopRecent?.();
    this.stopSearch?.();
    this.inputEl.removeEventListener("input", this.handleSearchInput, true);
    this.inputEl.removeEventListener("keydown", this.handleInputKeydown, true);
    super.onClose();
    this.finishClose();
  }

  override getSuggestions(query: string): Thread[] {
    this.emptyStateText = "No matching Codex threads";
    if (!query.trim()) return [...(this.host.threadCatalog.recentActiveThreadsSnapshot() ?? [])];
    const result = this.search;
    if (result?.error) this.emptyStateText = errorMessage(result.error);
    else if (result?.isFetching) this.emptyStateText = "Searching older Codex threads…";
    return threadSearchMatches(result?.value ?? [], query).map((match) => match.thread);
  }

  private readonly handleSearchInput = (event: Event): void => {
    if (event instanceof CatalogUpdateEvent || !this.inputEl.value.trim()) return;
    this.stopSearch ??= this.host.threadCatalog.watchActiveThreadSearch((result) => {
      this.search = result;
      // The input event that opens the subscription already renders its initial result.
      if (this.stopSearch && this.inputEl.value.trim()) this.inputEl.dispatchEvent(new CatalogUpdateEvent("input"));
    });
    void this.host.threadCatalog.fetchActiveThreadSearch().catch(() => {
      // The observed search result supplies the error to the modal.
    });
  };

  override renderSuggestion(thread: Thread, el: HTMLElement): void {
    const contentEl = el.createDiv({ cls: "suggestion-content" });
    contentEl.createDiv({ cls: "suggestion-title", text: threadDisplayTitle(thread) });
  }

  override onChooseSuggestion(thread: Thread, evt: MouseEvent | KeyboardEvent): void {
    const opening =
      "key" in evt && (evt.metaKey || evt.ctrlKey)
        ? this.host.openThreadInAvailableView(thread.id)
        : this.host.openThreadInCurrentView(thread.id);
    void opening.catch((error: unknown) => {
      new Notice(errorMessage(error));
    });
  }

  private readonly handleInputKeydown = (evt: KeyboardEvent): void => {
    if (evt.key !== "Enter" || (!evt.metaKey && !evt.ctrlKey)) return;
    evt.preventDefault();
    evt.stopImmediatePropagation();
    this.selectActiveSuggestion(evt);
  };
}
