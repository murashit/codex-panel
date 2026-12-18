import type { FocusEventHandler, KeyboardEventHandler, ComponentChild as UiNode } from "preact";

export function NavRow({
  main,
  actions,
  className = "",
  persistentActions = false,
  onFocusOut,
  onKeyDown,
}: {
  main: UiNode;
  actions: UiNode;
  className?: string;
  persistentActions?: boolean;
  onFocusOut?: FocusEventHandler<HTMLDivElement> | undefined;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement> | undefined;
}): UiNode {
  return (
    <div
      tabIndex={onFocusOut ? -1 : undefined}
      onPointerDown={(event) => {
        if (onFocusOut || event.pointerType === "touch" || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.ownerDocument.querySelector<HTMLElement>(":focus")?.blur();
      }}
      onFocusOut={onFocusOut}
      onKeyDown={onKeyDown}
      className={[
        "codex-panel-ui__nav-row",
        className,
        onFocusOut ? "codex-panel-ui__nav-row--editing" : "",
        persistentActions ? "codex-panel-ui__nav-row--actions-visible" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {main}
      <div className="codex-panel-ui__nav-row-actions">{actions}</div>
    </div>
  );
}

export function NavRowTitle({
  className,
  selected,
  children,
  onOpen,
}: {
  className: string;
  selected?: boolean;
  children: UiNode;
  onOpen?: () => void;
}): UiNode {
  if (!onOpen)
    return (
      <div tabIndex={-1} className={className}>
        {children}
      </div>
    );
  return (
    <div
      role="button"
      tabIndex={-1}
      className={className}
      aria-current={selected}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.isComposing || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (!event.repeat) onOpen();
      }}
    >
      {children}
    </div>
  );
}
