import type { ComponentChild as UiNode } from "preact";
import { ToolbarIconButton } from "../../../../shared/ui/icon.dom";
import { RovingActions } from "../../../../shared/ui/roving-actions.dom";
import { ThreadRows, type ThreadListActions } from "../../../threads/ui/thread-rows.dom";
import type { RateLimitSummary, ToolbarStatusRow, ToolbarStatusSection, ToolbarThreadRow, ToolbarViewModel } from "./model";

interface ToolbarPrimaryActions {
  toggleHistory: () => void;
  toggleChatActions: () => void;
  toggleStatusPanel: () => void;
}

interface ToolbarChatActions {
  startNewThread: () => void;
  startSideChat: () => void;
  compactContext: () => void;
  setGoal: () => void;
}

interface ToolbarStatusActions {
  connect: () => void;
  refreshStatus: () => void;
  copyDebugDetails: () => void;
}

export interface ToolbarActions {
  primary: ToolbarPrimaryActions;
  chat: ToolbarChatActions;
  status: ToolbarStatusActions;
  threads: ThreadListActions;
}

export function Toolbar({ model, actions }: { model: ToolbarViewModel; actions: ToolbarActions }): UiNode {
  const toggles = [
    {
      panel: "history",
      icon: "history",
      name: "thread list",
      className: "codex-panel__history-toggle",
      onClick: actions.primary.toggleHistory,
    },
    {
      panel: "chat-actions",
      icon: "messages-square",
      name: "chat actions",
      className: "codex-panel__new-chat",
      onClick: actions.primary.toggleChatActions,
    },
    {
      panel: "status",
      icon: "waypoints",
      name: "status",
      className: "codex-panel__status-menu-toggle",
      onClick: actions.primary.toggleStatusPanel,
    },
  ];
  return (
    <RovingActions
      className="codex-panel__toolbar"
      layout="panel"
      onEscape={(event) => {
        if (!model.openPanel) return;
        event.preventDefault();
        const toggle = event.currentTarget.querySelector<HTMLButtonElement>('.codex-panel__toolbar-buttons [aria-expanded="true"]');
        toggle?.focus();
        toggle?.click();
      }}
    >
      <div className="nav-header codex-panel__toolbar-primary">
        <div role="toolbar" data-panel-action-row="" className="nav-buttons-container codex-panel__toolbar-buttons">
          {toggles.map(({ panel, icon, name, className, onClick }) => {
            const open = model.openPanel === panel;
            return (
              <ToolbarIconButton
                key={panel}
                icon={icon}
                aria-expanded={open}
                label={`${open ? "Hide" : "Show"} ${name}`}
                className={open ? `${className} is-active` : className}
                onClick={onClick}
              />
            );
          })}
        </div>
      </div>
      <ToolbarPanel model={model} actions={actions} />
    </RovingActions>
  );
}

function ToolbarPanel({ model, actions }: { model: ToolbarViewModel; actions: ToolbarActions }): UiNode {
  if (!model.openPanel) return null;
  return (
    <div
      className={["codex-panel__toolbar-panel", model.openPanel === "status" ? "codex-panel__toolbar-panel--status" : ""]
        .filter(Boolean)
        .join(" ")}
      data-codex-panel-toolbar-panel={model.openPanel}
    >
      {model.openPanel === "history" ? (
        <ThreadList
          threads={model.threads}
          initialLoading={model.threadListLoading}
          fetching={model.threadListFetching}
          hasMore={model.hasMoreThreads}
          loadingMore={model.loadingMoreThreads}
          error={model.threadListError}
          actions={actions.threads}
        />
      ) : null}
      {model.openPanel === "chat-actions" ? <ChatActionsPanel model={model} actions={actions.chat} /> : null}
      {model.openPanel === "status" ? <StatusPanel model={model} actions={actions.status} /> : null}
    </div>
  );
}

function ChatActionsPanel({ model, actions }: { model: ToolbarViewModel; actions: ToolbarChatActions }): UiNode {
  return (
    <div className="codex-panel__chat-actions-panel-items">
      <ToolbarPanelItem
        label="Start new chat"
        onClick={actions.startNewThread}
        className="codex-panel__chat-actions-panel-item"
        disabled={model.newChatDisabled}
      />
      <ToolbarPanelItem
        label="Start side chat"
        onClick={actions.startSideChat}
        className="codex-panel__chat-actions-panel-item"
        disabled={model.sideChatStartDisabled}
      />
      <ToolbarPanelItem
        label="Compact context"
        onClick={actions.compactContext}
        className="codex-panel__chat-actions-panel-item"
        disabled={model.compactDisabled}
      />
      <ToolbarPanelItem
        label="Set goal..."
        onClick={actions.setGoal}
        className="codex-panel__chat-actions-panel-item"
        disabled={model.goalMutationDisabled}
      />
    </div>
  );
}

function StatusPanel({ model, actions }: { model: ToolbarViewModel; actions: ToolbarStatusActions }): UiNode {
  return (
    <>
      <div className="codex-panel__status-panel-items">
        <ToolbarPanelItem label={model.connectLabel} onClick={actions.connect} className="codex-panel__status-panel-item" />
        <ToolbarPanelItem label="Refresh" onClick={actions.refreshStatus} className="codex-panel__status-panel-item" />
        <ToolbarPanelItem label="Copy debug details" onClick={actions.copyDebugDetails} className="codex-panel__status-panel-item" />
      </div>
      <RateLimitPanel rateLimit={model.rateLimit} />
      <DiagnosticSectionsPanel title="Connection diagnostics" sections={model.diagnostics} />
      <DiagnosticSectionsPanel title="Permissions & Approvals" sections={model.permissionsAndApprovals} />
      <DiagnosticSectionsPanel title="Codex capabilities" sections={model.toolInventory} />
    </>
  );
}

function RateLimitPanel({ rateLimit }: { rateLimit: RateLimitSummary | null }): UiNode {
  if (!rateLimit) return null;
  return (
    <div className="codex-panel__limit-panel">
      <div className="codex-panel__limit-panel-title">Usage limit</div>
      <div className="codex-panel__limit-panel-list">
        {rateLimit.rows.map((row) => (
          <div
            key={`${row.label}:${row.value}:${row.resetLabel ?? ""}`}
            className={
              row.level === "danger"
                ? "codex-panel__limit-panel-row codex-panel__limit-panel-row--danger"
                : row.level === "warn"
                  ? "codex-panel__limit-panel-row codex-panel__limit-panel-row--warn"
                  : "codex-panel__limit-panel-row"
            }
          >
            <div className="codex-panel__limit-panel-label">{row.label}</div>
            <div className="codex-panel__limit-panel-value">{row.value}</div>
            <div className="codex-panel__limit-panel-meter-cell">
              {row.percent !== null && (
                <div
                  className={[
                    "codex-panel__limit-panel-meter",
                    row.meterDivisions ? "codex-panel__limit-panel-meter--divided" : "",
                    row.meterDivisions === 5
                      ? "codex-panel__limit-panel-meter--5"
                      : row.meterDivisions === 7
                        ? "codex-panel__limit-panel-meter--7"
                        : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={row.percent}
                >
                  <div className="codex-panel__limit-panel-fill" style={{ width: `${String(row.percent)}%` }} />
                </div>
              )}
            </div>
            <div className="codex-panel__limit-panel-reset">{row.resetLabel ?? ""}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function DiagnosticSectionsPanel({ title, sections }: { title: string; sections: ToolbarStatusSection[] }): UiNode {
  return (
    <div className="codex-panel__status-diagnostics">
      <div className="codex-panel__status-diagnostics-title">{title}</div>
      {sections.map((section) => (
        <DiagnosticSection key={section.title} section={section} />
      ))}
    </div>
  );
}

function DiagnosticRows({ rows }: { rows: ToolbarStatusRow[] }): UiNode {
  return (
    <dl className="codex-panel__status-diagnostics-list">
      {rows.map((row) => (
        <DiagnosticRow key={`${row.label}:${row.value}:${row.level ?? "normal"}`} row={row} />
      ))}
    </dl>
  );
}

function DiagnosticSection({ section }: { section: ToolbarStatusSection }): UiNode {
  return (
    <>
      {section.title ? <div className="codex-panel__status-diagnostics-section">{section.title}</div> : null}
      <DiagnosticRows rows={section.rows} />
    </>
  );
}

function DiagnosticRow({ row }: { row: ToolbarStatusRow }): UiNode {
  const level = row.level ?? "normal";
  return (
    <div
      className={
        level === "error"
          ? "codex-panel__status-diagnostics-row codex-panel__status-diagnostics-row--error"
          : level === "warning"
            ? "codex-panel__status-diagnostics-row codex-panel__status-diagnostics-row--warning"
            : "codex-panel__status-diagnostics-row"
      }
    >
      <dt>{row.label}</dt>
      <dd>{row.value}</dd>
    </div>
  );
}

function ThreadList({
  threads,
  initialLoading,
  fetching,
  hasMore,
  loadingMore,
  error,
  actions,
}: {
  threads: ToolbarThreadRow[];
  initialLoading: boolean;
  fetching: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  error: string | null;
  actions: ThreadListActions;
}): UiNode {
  if (threads.length === 0 && !hasMore && !error) {
    return (
      <div className="codex-panel__threads">
        <ToolbarPanelItem
          label={initialLoading ? "Loading threads…" : "No threads"}
          disabled={true}
          className="codex-panel__thread codex-panel__thread--empty"
        />
      </div>
    );
  }
  return (
    <div className="codex-panel__threads">
      <ThreadRows rows={threads} actions={actions} />
      {error ? (
        <div className="codex-panel__thread-list-status" role="status">
          {error}
        </div>
      ) : null}
      {hasMore ? (
        <ToolbarPanelItem
          label={loadingMore ? "Loading more threads…" : "Load more threads"}
          disabled={fetching || loadingMore}
          className="codex-panel__thread codex-panel__thread--load-more"
          onClick={actions.loadMore}
        />
      ) : null}
    </div>
  );
}

function ToolbarPanelItem({
  label,
  disabled,
  className,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  className: string;
  onClick?: () => void;
}): UiNode {
  const itemClassName = `codex-panel-ui__nav-item codex-panel__toolbar-panel-item ${className}${disabled ? " is-disabled" : ""}`;
  const content = <span className="codex-panel__toolbar-panel-label">{label}</span>;
  if (!onClick) return <div className={itemClassName}>{content}</div>;
  return (
    <button type="button" tabIndex={-1} className={itemClassName} data-panel-action-row="" disabled={disabled} onClick={onClick}>
      {content}
    </button>
  );
}
