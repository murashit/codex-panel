import { Scope, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { VIEW_TYPE_CODEX_PANEL } from "../../../constants";
import { isObjectValue } from "../../../domain/objects/object-value";
import { RuntimeItemView } from "../../../shared/obsidian/runtime-item-view.obsidian";
import { registerViewPointerDown } from "../../../shared/obsidian/view-pointer.obsidian";
import { renameAt } from "../../threads/ui/thread-rows.dom";
import { createLocalIdSource } from "../application/local-id-source";
import type { ChatPanelHandle, ChatViewRuntimeOwner, CodexChatHost } from "./contracts";
import { ChatPanelSession } from "./session/session";
import { chatPanelViewState } from "./view-state";

export class CodexChatView extends RuntimeItemView<ChatPanelSession> {
  private detachedState: Record<string, unknown> | null = null;
  private readonly viewId = createLocalIdSource().next("codex-panel");

  constructor(
    leaf: WorkspaceLeaf,
    private readonly runtimeOwner: ChatViewRuntimeOwner,
  ) {
    super(leaf);
    this.scope = new Scope(this.app.scope);
    this.scope.register([], "F2", (event) => {
      const root = this.contentEl;
      const active = root.ownerDocument.activeElement;
      if (!this.session || event.isComposing || event.defaultPrevented || !active || !root.contains(active)) return;
      if (renameAt(active, event.repeat)) return false;
      return;
    });
    this.scope.register([], "F6", (event) => {
      if (!this.session || event.isComposing || event.defaultPrevented) return;
      const root = this.contentEl;
      const active = root.ownerDocument.activeElement;
      const toolbar = root.querySelector<HTMLElement>(".codex-panel__toolbar");
      const header = root.querySelector<HTMLElement>(".codex-panel__conversation-header");
      const toggle = toolbar?.querySelector<HTMLElement>('[aria-expanded="true"]') ?? toolbar?.querySelector<HTMLElement>("button:enabled");
      const action = header?.querySelector<HTMLElement>("button:enabled:not([data-thread-rename-control])");
      if (toggle && !toolbar?.contains(active) && !header?.contains(active)) toggle.focus();
      else if (action && !header?.contains(active)) action.focus();
      else this.session.focusComposer({ force: true });
      return false;
    });
    this.runtimeOwner.attachChatView(this);
  }

  get surface(): ChatPanelHandle {
    if (!this.session) throw new Error("Codex chat view is not attached to an execution runtime.");
    return this.session;
  }

  isRuntimeAttached(): boolean {
    return this.session !== undefined;
  }

  attachRuntime(plugin: CodexChatHost): void {
    const attached = this.attachSession(
      (owner) =>
        new ChatPanelSession(
          {
            obsidian: {
              app: this.app,
              owner,
              viewId: this.viewId,
              registerEvent: (eventRef) => {
                owner.registerEvent(eventRef);
              },
              registerPointerDown: (handler) => {
                registerViewPointerDown(owner, this.app.workspace, this.containerEl, handler);
              },
              requestWorkspaceLayoutSave: () => {
                void this.app.workspace.requestSaveLayout();
              },
              isForeground: () => this.app.workspace.getActiveViewOfType(CodexChatView) === this,
            },
            plugin,
            view: {
              panelRoot: () => this.contentEl,
              reveal: () => {
                this.containerEl.ownerDocument.defaultView?.focus();
                void this.app.workspace.revealLeaf(this.leaf);
              },
              viewWindow: () => this.containerEl.doc.defaultView,
              refreshTabHeader: () => {
                this.refreshTabHeader();
              },
            },
          },
          this.detachedState,
        ),
    );
    if (attached) this.detachedState = null;
  }

  override detachRuntime() {
    this.detachedState = this.snapshotBeforeDetach();
    return super.detachRuntime();
  }

  private snapshotBeforeDetach() {
    try {
      return this.session?.persistedState() ?? this.detachedState;
    } catch {
      return this.detachedState;
    }
  }

  override getViewType(): string {
    return VIEW_TYPE_CODEX_PANEL;
  }

  override getDisplayText(): string {
    if (this.session) return this.session.displayTitle();
    const title = this.detachedViewState()["threadTitle"];
    return typeof title === "string" ? title : "Codex";
  }

  override getIcon(): string {
    return "bot-message-square";
  }

  override getState(): Record<string, unknown> {
    return this.session?.persistedState() ?? this.detachedViewState();
  }

  override async setState(state: unknown, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    if (this.session) {
      this.session.applyViewState(state);
      return;
    }
    this.detachedState = isObjectValue(state) ? { ...state } : chatPanelViewState();
  }

  private refreshTabHeader(): void {
    const leaf = this.leaf as WorkspaceLeaf & {
      updateHeader?: () => void;
      updateDisplay?: () => void;
    };
    if (typeof leaf.updateHeader === "function") {
      leaf.updateHeader();
    } else if (typeof leaf.updateDisplay === "function") {
      leaf.updateDisplay();
    }
  }

  private detachedViewState(): Record<string, unknown> {
    return this.detachedState ?? chatPanelViewState();
  }
}
