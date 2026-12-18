import type { ComponentChild as UiNode } from "preact";
import { RovingActions } from "../../../../shared/ui/roving-actions.dom";
import { Icon, IconButton } from "../../../../shared/ui/icon.dom";
import { threadControls, type ThreadActions, type ThreadControlModel } from "../../../threads/ui/thread-controls.dom";

export interface ConversationHeaderProps {
  title: string;
  thread?: ThreadControlModel | undefined;
  actions?: ThreadActions | undefined;
  persistence:
    | { kind: "selectable"; ephemeral: boolean; disabled: boolean; onToggle: () => void }
    | { kind: "fixed"; ephemeral: boolean }
    | null;
}

export function ConversationHeader({ title, persistence, thread, actions }: ConversationHeaderProps): UiNode {
  const icon = persistence?.ephemeral ? "message-square-dashed" : "message-square";
  const controls = thread && actions ? threadControls(thread, actions) : null;
  return (
    <RovingActions
      layout="toolbar"
      onFocusOut={controls?.onFocusOut}
      onEscape={controls?.onEscape}
      className={`codex-panel__conversation-header${controls?.input ? " codex-panel__conversation-header--editing" : ""}${thread?.archiveConfirm.active ? " codex-panel__archive-confirm codex-panel__conversation-header--confirming" : ""}`}
    >
      {persistence?.kind === "selectable" ? (
        <IconButton
          tabIndex={-1}
          icon={icon}
          label={persistence.ephemeral ? "Use regular conversation" : "Use temporary conversation"}
          className="clickable-icon codex-panel-ui__nav-row-action codex-panel__conversation-persistence codex-panel__conversation-toggle"
          disabled={persistence.disabled}
          onClick={persistence.onToggle}
        />
      ) : persistence ? (
        <span
          className="codex-panel-ui__nav-row-action codex-panel__conversation-persistence"
          role="img"
          aria-label={persistence.ephemeral ? "Temporary conversation" : "Regular conversation"}
        >
          <Icon icon={icon} />
        </span>
      ) : (
        <span className="codex-panel-ui__nav-row-action codex-panel__conversation-persistence" aria-hidden="true" />
      )}
      {controls?.input ?? <span className="codex-panel__conversation-title">{title}</span>}
      {controls?.input ? controls.action : controls ? <div className="codex-panel__conversation-actions">{controls.action}</div> : null}
    </RovingActions>
  );
}
