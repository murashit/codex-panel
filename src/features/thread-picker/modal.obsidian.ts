import { type App, Notice, Platform, SuggestModal } from "obsidian";
import { createActor, fromPromise, setup } from "xstate";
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
  modal.start();
  return modal;
}

// A catalog update redraws native suggestions without requesting a search.
class CatalogUpdateEvent extends Event {}

class ThreadPickerModal extends SuggestModal<Thread> {
  private readonly lifecycle = createActor(this.pickerMachine());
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

  start(): void {
    this.lifecycle.start();
  }

  private pickerMachine() {
    const types: { events?: { type: "close" } | { type: "nativeClosed" } } = {};
    return setup({
      types,
      actors: {
        load: fromPromise(async () => {
          const catalog = this.host.threadCatalog;
          const threads = await (catalog.recentActiveThreadsSnapshot() ?? catalog.fetchActiveThreads());
          if (!threads.length && !catalog.hasMoreActiveThreads()) throw new Error("No Codex threads found.");
        }),
      },
    }).createMachine({
      initial: "loading",
      states: {
        loading: {
          invoke: {
            src: "load",
            onDone: "open",
            onError: {
              target: "closed",
              actions: ({ event }) => {
                new Notice(errorMessage(event.error));
              },
            },
          },
          on: { close: "closed" },
        },
        open: {
          entry: () => {
            try {
              this.open();
            } catch (error) {
              new Notice(errorMessage(error));
              this.close();
            }
          },
          on: {
            close: {
              target: "closing",
              actions: () => {
                super.close();
              },
            },
            nativeClosed: "closed",
          },
        },
        closing: { on: { nativeClosed: "closed" } },
        closed: {
          type: "final",
          entry: () => {
            this.onClosed();
          },
        },
      },
    });
  }

  override close(): void {
    this.lifecycle.send({ type: "close" });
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
    this.lifecycle.send({ type: "nativeClosed" });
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
