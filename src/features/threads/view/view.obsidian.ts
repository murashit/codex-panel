import type { WorkspaceLeaf } from "obsidian";
import { VIEW_TYPE_CODEX_THREADS } from "../../../constants";
import { RuntimeItemView } from "../../../shared/obsidian/runtime-item-view.obsidian";
import { registerViewPointerDown } from "../../../shared/obsidian/view-pointer.obsidian";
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
