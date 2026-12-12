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
      onFocusOut={onFocusOut}
      onKeyDown={onKeyDown}
      className={["codex-panel-ui__nav-row", className, persistentActions ? "codex-panel-ui__nav-row--actions-visible" : ""]
        .filter(Boolean)
        .join(" ")}
    >
      {main}
      <div className="codex-panel-ui__nav-row-actions">{actions}</div>
    </div>
  );
}
