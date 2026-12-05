import type { ViewStateResult, WorkspaceLeaf } from "obsidian";
import { VIEW_TYPE_CODEX_PANEL } from "../../../constants";
import { isObjectValue } from "../../../domain/objects/object-value";
import { RuntimeItemView } from "../../../shared/obsidian/runtime-item-view.obsidian";
import { registerViewPointerDown } from "../../../shared/obsidian/view-pointer.obsidian";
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
    if (this.session) {
      try {
        this.detachedState = this.session.persistedState();
      } catch {
        // The base view owns both the session and its Obsidian component; it releases them together.
      }
    }
    return super.detachRuntime();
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
