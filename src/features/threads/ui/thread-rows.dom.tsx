import { Fragment, type ComponentChild as UiNode } from "preact";
import { NavRow, NavRowTitle } from "../../../shared/ui/nav-row.dom";
import type { ThreadRowCoreProjection } from "./row-projection";
import { type ThreadActions, threadControls } from "./thread-controls.dom";

export interface ThreadListActions extends ThreadActions {
  loadMore: () => void;
  resume: (threadId: string) => void;
  setPinned: (threadId: string, isPinned: boolean) => void;
}

type Row = ThreadRowCoreProjection & {
  readonly renameDisabled?: boolean;
  readonly liveStatus?: "pending" | "running" | "unread" | "open" | null;
};

export function ThreadRows({ rows, actions }: { rows: readonly Row[]; actions: ThreadListActions }): UiNode {
  return rows.map((row, index) => (
    <Fragment key={row.threadId}>
      {!row.isPinned && rows[index - 1]?.isPinned ? <hr className="codex-panel-threads__group-divider" /> : null}
      <ThreadRow row={row} actions={actions} />
    </Fragment>
  ));
}

function ThreadRow({ row, actions }: { row: Row; actions: ThreadListActions }): UiNode {
  const { threadId, selected, archiveConfirm, liveStatus } = row;
  const controls = threadControls(row, actions, () => {
    actions.setPinned(threadId, !row.isPinned);
  });
  const rowClassName = [
    "codex-panel-threads__row",
    selected ? "is-selected" : "",
    archiveConfirm.active ? "codex-panel__archive-confirm" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const mainClassName = [
    "codex-panel-ui__nav-item codex-panel-threads__row-main",
    liveStatus ? statusClasses[liveStatus] : "",
    selected ? "codex-panel-threads__row--selected" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <NavRow
      className={rowClassName}
      persistentActions={!!row.rename || archiveConfirm.active}
      onFocusOut={controls.onFocusOut}
      onKeyDown={controls.onEscape}
      main={
        controls.input ? (
          <NavRowTitle className={mainClassName}>
            <div className="codex-panel-threads__rename-field">{controls.input}</div>
          </NavRowTitle>
        ) : (
          <NavRowTitle
            className={mainClassName}
            selected={selected}
            onOpen={() => {
              actions.resume(threadId);
            }}
          >
            <span className="codex-panel-threads__row-title">{row.title}</span>
          </NavRowTitle>
        )
      }
      actions={controls.action}
    />
  );
}

const statusClasses = {
  open: "codex-panel-threads__row--open",
  pending: "codex-panel-threads__row--pending",
  unread: "codex-panel-threads__row--unread",
  running: "codex-panel-threads__row--running",
};

export function renameAt(active: Element, repeat: boolean): boolean {
  const row = active.closest(".codex-panel-threads__row, .codex-panel__conversation-header");
  if (!row) return false;
  if (!repeat) row.querySelector<HTMLButtonElement>("[data-thread-rename]:enabled")?.click();
  return true;
}
