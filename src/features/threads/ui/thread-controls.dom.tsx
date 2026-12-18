import type { TargetedFocusEvent, TargetedKeyboardEvent, ComponentChild as UiNode } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { IconButton, type IconButtonProps } from "../../../shared/ui/icon.dom";
import type { ThreadRowCoreProjection } from "./row-projection";
import type { ThreadRenameEditor } from "./thread-rename-editor";

let nextRenameLabelId = 0;

export interface ThreadActions {
  rename: Pick<ThreadRenameEditor, "start" | "updateDraft" | "save" | "cancel" | "autoName" | "cancelAutoName">;
  archive: {
    setConfirmation: (threadId: string | null) => void;
    confirm: (threadId: string, saveMarkdown: boolean) => void;
  };
}

export type ThreadControlModel = Pick<ThreadRowCoreProjection, "threadId" | "archiveDisabled" | "archiveConfirm" | "rename"> & {
  readonly renameDisabled?: boolean;
  readonly isPinned?: boolean;
};

function ThreadActionControls({
  thread,
  actions,
  onPinChange,
}: {
  thread: ThreadControlModel;
  actions: ThreadActions;
  onPinChange?: (() => void) | undefined;
}): UiNode {
  const { threadId, isPinned, renameDisabled, archiveDisabled, archiveConfirm } = thread;
  if (archiveConfirm.active) {
    const choice = (saveMarkdown: boolean, primary: boolean) => (
      <ThreadControlButton
        icon={saveMarkdown ? "save" : "trash"}
        label={saveMarkdown ? "Save and archive thread" : "Archive thread without saving"}
        className={primary ? "codex-panel-threads__archive-default" : "codex-panel-threads__archive-alternate"}
        key={saveMarkdown ? "save" : "discard"}
        data-focus-group="archive"
        disabled={archiveDisabled}
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.repeat) event.preventDefault();
        }}
        onAction={() => {
          actions.archive.confirm(threadId, saveMarkdown);
        }}
      />
    );
    return (
      <>
        {choice(archiveConfirm.defaultSaveMarkdown, true)}
        {choice(!archiveConfirm.defaultSaveMarkdown, false)}
      </>
    );
  }

  return (
    <>
      <ThreadControlButton
        data-thread-rename=""
        icon="pencil"
        label="Rename thread"
        disabled={renameDisabled}
        onAction={() => {
          actions.rename.start(threadId);
        }}
      />
      <ThreadControlButton
        icon="archive"
        label="Archive thread"
        key="archive"
        data-focus-group="archive"
        disabled={archiveDisabled}
        onAction={() => {
          actions.archive.setConfirmation(threadId);
        }}
      />
      {onPinChange ? (
        <ThreadControlButton
          icon="star"
          label={isPinned ? "Unpin thread" : "Pin thread"}
          className={isPinned ? "codex-panel-threads__pin-button--pinned" : ""}
          aria-pressed={isPinned === true}
          onAction={onPinChange}
        />
      ) : null}
    </>
  );
}

export function threadControls(thread: ThreadControlModel, actions: ThreadActions, onPinChange?: () => void) {
  const { threadId, rename: state } = thread;
  if (!state)
    return {
      input: null,
      action: <ThreadActionControls thread={thread} actions={actions} onPinChange={onPinChange} />,
      onEscape: (event: TargetedKeyboardEvent<HTMLElement>) => {
        if (event.key !== "Escape" || event.isComposing) return;
        const title = event.currentTarget.querySelector<HTMLElement>("[aria-current]");
        if (!thread.archiveConfirm.active && (!title || event.target === title)) return;
        event.preventDefault();
        event.stopPropagation();
        if (thread.archiveConfirm.active) actions.archive.setConfirmation(null);
        title?.focus();
      },
    };
  const { rename } = actions;
  const busy = state.kind !== "editing";
  const generating = state.kind === "generating";
  const save = (value: string) => {
    rename.save(threadId, value);
  };
  return {
    input: (
      <ThreadRenameInput
        value={state.draft}
        busy={busy}
        onUpdate={(value) => {
          rename.updateDraft(threadId, value);
        }}
        onSave={save}
      />
    ),
    action: (
      <ThreadControlButton
        icon={generating ? "x" : "sparkles"}
        label={generating ? "Cancel auto-name" : "Auto-name thread"}
        data-thread-rename-control=""
        tabIndex={0}
        disabled={state.kind === "saving" || (!generating && !state.canAutoName)}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onAction={() => {
          if (generating) rename.cancelAutoName(threadId);
          else rename.autoName(threadId);
        }}
      />
    ),
    onFocusOut: (event: TargetedFocusEvent<HTMLElement>) => {
      const controls = [...event.currentTarget.querySelectorAll("[data-thread-rename-control]")];
      if (!controls.some((control) => control === event.target)) return;
      if (busy || controls.some((control) => control === event.relatedTarget)) return;
      const input = event.currentTarget.querySelector<HTMLInputElement>("input[data-thread-rename-control]");
      if (input) save(input.value);
    },
    onEscape: (event: TargetedKeyboardEvent<HTMLElement>) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (!busy) rename.cancel(threadId);
    },
  };
}

function ThreadRenameInput({
  value,
  busy,
  onUpdate,
  onSave,
}: {
  value: string;
  busy: boolean;
  onUpdate: (value: string) => void;
  onSave: (value: string) => void;
}): UiNode {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const labelId = useRef<string | null>(null);
  if (labelId.current === null) labelId.current = `codex-panel-thread-name-${String(++nextRenameLabelId)}`;
  useLayoutEffect(() => {
    if (!busy) focusRenameInput(inputRef.current);
  }, [value, busy]);

  return (
    <>
      <span id={labelId.current} hidden>
        Thread name
      </span>
      <input
        ref={inputRef}
        className="codex-panel-ui__nav-inline-input codex-panel-threads__rename-input"
        type="text"
        data-thread-rename-control=""
        aria-labelledby={labelId.current}
        value={value}
        disabled={busy}
        onInput={(event) => {
          onUpdate(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (!event.isComposing && !busy) onSave(event.currentTarget.value);
            return;
          }
        }}
      />
    </>
  );
}

function ThreadControlButton({
  className = "",
  onAction,
  ...props
}: {
  className?: string;
  onAction: () => void;
} & Omit<IconButtonProps, "className" | "onClick" | "type">): UiNode {
  return (
    <IconButton
      tabIndex={-1}
      {...props}
      className={`clickable-icon codex-panel-ui__nav-row-action ${className}`}
      onClick={(event) => {
        event.stopPropagation();
        onAction();
      }}
    />
  );
}

function focusRenameInput(input: HTMLInputElement | null): void {
  if (!input || input.ownerDocument.activeElement === input) return;
  input.focus();
  input.select();
}
