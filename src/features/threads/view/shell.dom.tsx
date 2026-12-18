import type { ComponentChild as UiNode } from "preact";
import { renderObsidianUiRoot } from "../../../shared/obsidian/preact-root.obsidian";
import { RovingActions } from "../../../shared/ui/roving-actions.dom";
import { ToolbarIconButton } from "../../../shared/ui/icon.dom";
import { unmountUiRoot } from "../../../shared/ui/preact-root.dom";
import { ThreadRows, type ThreadListActions } from "../ui/thread-rows.dom";
import type { ThreadsRowModel } from "./state";

export interface ThreadsViewShellModel {
  status: { kind: "loading" | "error"; message: string } | null;
  loading: boolean;
  fetching?: boolean;
  hasMore?: boolean;
  rows: ThreadsRowModel[];
}

export interface ThreadsViewShellActions extends ThreadListActions {
  refresh: () => void;
  openNewPanel: () => void;
}

export function renderThreadsViewShell(parent: HTMLElement, model: ThreadsViewShellModel, actions: ThreadsViewShellActions): void {
  renderObsidianUiRoot(parent, <ThreadsViewShell model={model} actions={actions} />);
}

export function unmountThreadsViewShell(parent: HTMLElement | null): void {
  unmountUiRoot(parent);
}

export function isThreadsArchiveConfirmPointer(event: PointerEvent, root: HTMLElement, viewWindow: Window): boolean {
  const target = event.target;
  const domWindow = viewWindow.document.defaultView;
  if (!domWindow || !(target instanceof domWindow.Element)) return false;
  const archiveConfirm = target.closest(".codex-panel__archive-confirm");
  return Boolean(archiveConfirm && root.contains(archiveConfirm));
}

function ThreadsViewShell({ model, actions }: { model: ThreadsViewShellModel; actions: ThreadsViewShellActions }): UiNode {
  return (
    <RovingActions layout="panel" className="codex-panel-threads">
      <div className="nav-header codex-panel-threads__toolbar">
        <div role="toolbar" data-panel-action-row="" className="nav-buttons-container codex-panel-threads__toolbar-actions">
          <ToolbarIconButton icon="message-square-plus" label="Open new panel" onClick={actions.openNewPanel} />
          <ToolbarIconButton icon="refresh-cw" label="Refresh threads" onClick={actions.refresh} />
        </div>
      </div>
      <div className="codex-panel-threads__list">
        {model.rows.length === 0 && !model.hasMore ? <ThreadsViewState status={model.status} /> : null}
        <ThreadRows rows={model.rows} actions={actions} />
        {model.hasMore ? (
          <button
            type="button"
            data-panel-action-row=""
            tabIndex={-1}
            className="codex-panel-ui__nav-item codex-panel-threads__load-more"
            disabled={model.fetching ?? model.loading}
            onClick={actions.loadMore}
          >
            {model.loading ? "Loading..." : "Load more threads"}
          </button>
        ) : null}
      </div>
    </RovingActions>
  );
}

function ThreadsViewState({ status }: { status: ThreadsViewShellModel["status"] }): UiNode {
  const className = ["codex-panel-threads__state", status ? "codex-panel-threads__status" : "codex-panel-threads__empty"]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={className} role={status ? "status" : undefined}>
      {status?.message ?? "No threads"}
    </div>
  );
}
