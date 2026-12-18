import { Scope, type WorkspaceLeaf } from "obsidian";
import { VIEW_TYPE_CODEX_THREADS } from "../../../constants";
import { RuntimeItemView } from "../../../shared/obsidian/runtime-item-view.obsidian";
import { registerViewPointerDown } from "../../../shared/obsidian/view-pointer.obsidian";
import { renameAt } from "../ui/thread-rows.dom";
import { type ThreadsViewHost, ThreadsViewSession } from "./session";

export interface ThreadsRuntimeView {
  attachRuntime(host: ThreadsViewHost): void;
  detachRuntime(): void;
}

export interface ThreadsViewRuntimeOwner {
  attachThreadsView(view: ThreadsRuntimeView): void;
}

export class CodexThreadsView extends RuntimeItemView<ThreadsViewSession> {
  constructor(
    leaf: WorkspaceLeaf,
    private readonly runtimeOwner: ThreadsViewRuntimeOwner,
  ) {
    super(leaf);
    this.scope = new Scope(this.app.scope);
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "Enter", "F2"]) {
      this.scope.register([], key, (event) => {
        if (!this.session || event.isComposing || event.defaultPrevented) return;
        if (navigateThreads(this.containerEl, key, event.repeat)) return false;
        return;
      });
    }
    this.runtimeOwner.attachThreadsView(this);
  }

  attachRuntime(plugin: ThreadsViewHost): void {
    this.attachSession(
      (owner) =>
        new ThreadsViewSession({
          root: this.containerEl,
          host: plugin,
          registerPointerDown: (handler) => {
            registerViewPointerDown(owner, this.app.workspace, this.containerEl, handler);
          },
          viewWindow: () => this.containerEl.doc.defaultView,
        }),
    );
  }

  override getViewType(): string {
    return VIEW_TYPE_CODEX_THREADS;
  }

  override getDisplayText(): string {
    return "Codex threads";
  }

  override getIcon(): string {
    return "list-video";
  }

  refresh(): Promise<void> {
    return this.session?.refresh() ?? Promise.resolve();
  }

  applyThreadUnavailable(threadId: string): void {
    this.session?.applyThreadUnavailable(threadId);
  }
}

function navigateThreads(root: HTMLElement, key: string, repeat: boolean): boolean {
  const { body, activeElement: active } = root.ownerDocument;
  if (active !== body) {
    if (key !== "F2" || !active || !root.contains(active)) return false;
    return renameAt(active, repeat);
  }
  const items = root.querySelectorAll<HTMLElement>(".codex-panel-threads__row-main[aria-current], .codex-panel-threads__load-more:enabled");
  const current = root.querySelector<HTMLElement>('[aria-current="true"]') ?? items[0];
  if (!current) {
    if (key === "Enter" || key === "F2") return false;
    root.querySelector<HTMLElement>('[role="toolbar"] button:enabled')?.focus();
  } else if (key === "F2") return renameAt(current, repeat);
  else if (key === "Enter") {
    if (!repeat) current.click();
  } else if (key === "Home") items[0]?.focus();
  else if (key === "End") items[items.length - 1]?.focus();
  else current.focus();
  return true;
}
