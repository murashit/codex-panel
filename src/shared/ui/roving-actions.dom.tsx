import {
  Component,
  createRef,
  type ComponentChildren,
  type FocusEventHandler,
  type KeyboardEventHandler,
  type TargetedKeyboardEvent,
} from "preact";

interface FocusSnapshot {
  row: HTMLElement;
  active: Element;
  index: number;
}

interface Props {
  className: string;
  children?: ComponentChildren;
  layout: "panel" | "toolbar" | "messages";
  onFocusOut?: FocusEventHandler<HTMLDivElement> | undefined;
  onEscape?: KeyboardEventHandler<HTMLDivElement> | undefined;
}

export class RovingActions extends Component<Props> {
  private readonly root = createRef<HTMLDivElement>();
  private lastFocused: HTMLElement | undefined;

  private get rowSelector() {
    switch (this.props.layout) {
      case "messages":
        return "[data-message-actions]:not(details:not([open]) *)";
      case "panel":
        return "[data-panel-action-row], .codex-panel-ui__nav-row";
      case "toolbar":
        return null;
    }
  }

  override render({ className, children, layout }: Props) {
    return (
      <div
        ref={this.root}
        className={className}
        role={layout === "toolbar" ? "toolbar" : "group"}
        tabIndex={this.props.onFocusOut ? -1 : undefined}
        onFocusOut={this.props.onFocusOut}
        onFocusIn={this.updateEntry}
        onKeyDown={this.move}
      >
        {children}
      </div>
    );
  }

  override componentDidMount(): void {
    this.updateEntry();
  }

  override getSnapshotBeforeUpdate(): FocusSnapshot | null {
    const root = this.root.current;
    const active = root?.ownerDocument.activeElement;
    if (!root || !active || !root.contains(active)) return null;
    const row = this.rowSelector ? active.closest<HTMLElement>(this.rowSelector) : root;
    if (!row) return null;
    return { row, active, index: this.rowElements().indexOf(row) };
  }

  override componentDidUpdate(_props: Props, _state: unknown, previous: FocusSnapshot | null): void {
    const root = this.root.current;
    const active = root?.ownerDocument.activeElement;
    if (
      previous &&
      root &&
      (active === previous.row || active === root.ownerDocument.body || (active === previous.active && active.matches(":disabled")))
    ) {
      const { row, active: before, index } = previous;
      const controls = root.contains(row) ? this.controls(row) : [];
      const group = before.getAttribute("data-focus-group");
      const same = controls.find((el) => el === before) ?? controls.find((el) => group && el.getAttribute("data-focus-group") === group);
      const target = same ?? controls[0] ?? (root.contains(row) && row.hasAttribute("tabindex") && !row.matches(":disabled") ? row : null);
      if (target) target.focus();
      else {
        const rows = this.rows();
        rows[Math.min(index, rows.length - 1)]?.[0]?.focus();
      }
    }
    this.updateEntry();
  }

  private controls(row: HTMLElement): HTMLElement[] {
    const selector = 'button:enabled:not([data-thread-rename-control]), [role="button"][aria-current]';
    if (row.matches(selector)) return [row];
    return [...row.querySelectorAll<HTMLElement>(selector)];
  }

  private rowElements(): HTMLElement[] {
    const root = this.root.current;
    if (!root) return [];
    return this.rowSelector ? [...root.querySelectorAll<HTMLElement>(this.rowSelector)] : [root];
  }

  private rows(): HTMLElement[][] {
    return this.rowElements()
      .map((row) => this.controls(row))
      .filter((row) => row.length);
  }

  private readonly updateEntry = (): void => {
    if (this.props.layout !== "messages") return;
    const rows = this.rows();
    const controls = rows.flat();
    const active = this.root.current?.ownerDocument.activeElement;
    this.lastFocused = controls.find((button) => button === active) ?? controls.find((button) => button === this.lastFocused);
    const entry = this.lastFocused ?? rows.at(-1)?.[0];
    for (const button of controls) {
      const index = button === entry ? 0 : -1;
      if (button.tabIndex !== index) button.tabIndex = index;
    }
  };

  private readonly move = (event: TargetedKeyboardEvent<HTMLDivElement>): void => {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key === "Escape") {
      this.props.onEscape?.(event);
      return;
    }
    const current = event.currentTarget.ownerDocument.activeElement;
    if (!current || current !== event.target) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const { key } = event;
    if (!key.startsWith("Arrow") && key !== "Home" && key !== "End") return;
    const rows = this.rows();
    const i = rows.findIndex((row) => row.some((el) => el === current));
    const row = rows[i];
    if (!row) return;
    const toolbar = this.props.layout === "panel" ? rows[0] : undefined;
    const column = row.findIndex((el) => el === current);
    let target: HTMLElement | undefined;
    if (key === "ArrowLeft") target = row[column - 1];
    else if (key === "ArrowRight") target = row[column + 1];
    else if (key === "ArrowUp") {
      const above = rows[i - 1];
      target = (above === toolbar ? toolbar?.find((button) => button.getAttribute("aria-expanded") === "true") : undefined) ?? above?.[0];
    } else if (key === "ArrowDown") {
      target =
        row === toolbar && current.getAttribute("aria-expanded") === "true"
          ? rows.flat().find((button) => button.getAttribute("aria-current") === "true")
          : undefined;
      target ??= rows[i + 1]?.[0];
    } else if (row === toolbar || !this.rowSelector) target = key === "Home" ? row[0] : row.at(-1);
    else if (key === "Home") target = rows[toolbar ? 1 : 0]?.[0];
    else if (key === "End") target = rows.at(-1)?.[0];
    else return;
    event.preventDefault();
    event.stopPropagation();
    target?.focus();
  };
}
