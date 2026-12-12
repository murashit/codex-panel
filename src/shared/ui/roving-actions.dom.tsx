import { Component, createRef, type ComponentChildren, type TargetedKeyboardEvent } from "preact";

interface FocusSnapshot {
  row: HTMLElement;
  active: Element;
}

interface Props {
  className: string;
  children?: ComponentChildren;
  startAtEnd?: boolean;
  rowSelector?: string;
}

export class RovingActions extends Component<Props> {
  private readonly root = createRef<HTMLDivElement>();
  private lastFocused: HTMLButtonElement | undefined;

  override render({ className, children, rowSelector }: Props) {
    return (
      <div
        ref={this.root}
        className={className}
        role={rowSelector ? "group" : "toolbar"}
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
    const row = this.props.rowSelector ? active.closest<HTMLElement>(this.props.rowSelector) : root;
    return row ? { row, active } : null;
  }

  override componentDidUpdate(_props: Props, _state: unknown, previous: FocusSnapshot | null): void {
    const root = this.root.current;
    const active = root?.ownerDocument.activeElement;
    if (
      previous &&
      root &&
      (active === previous.row || active === root.ownerDocument.body || (active === previous.active && active.matches(":disabled")))
    ) {
      const { row, active: before } = previous;
      if (!root.contains(row)) this.rows()[0]?.[0]?.focus();
      else {
        const enabled = [...row.querySelectorAll<HTMLButtonElement>("button:enabled")];
        (enabled.find((button) => button === before) ?? enabled[0] ?? row).focus();
      }
    }
    this.updateEntry();
  }

  private rows(): HTMLButtonElement[][] {
    const root = this.root.current;
    if (!root) return [];
    const { rowSelector } = this.props;
    const rows = rowSelector ? [...root.querySelectorAll(rowSelector)] : [root];
    return rows
      .map((row) => [...row.querySelectorAll<HTMLButtonElement>("button:enabled:not([data-thread-rename-control])")])
      .filter((row) => row.length);
  }

  private readonly updateEntry = (): void => {
    const rows = this.rows();
    const controls = rows.flat();
    const active = this.root.current?.ownerDocument.activeElement;
    this.lastFocused = controls.find((button) => button === active) ?? controls.find((button) => button === this.lastFocused);
    const initial = this.props.startAtEnd ? rows.at(-1)?.[0] : controls.find((button) => button.getAttribute("aria-current") === "true");
    const entry = this.lastFocused ?? initial ?? controls[0];
    for (const button of controls) {
      const index = button === entry ? 0 : -1;
      if (button.tabIndex !== index) button.tabIndex = index;
    }
  };

  private readonly move = (event: TargetedKeyboardEvent<HTMLDivElement>): void => {
    const current = this.lastFocused;
    if (!current || event.target !== current || event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const { key } = event;
    if (!key.startsWith("Arrow") && key !== "Home" && key !== "End") return;
    const rows = this.rows();
    const i = rows.findIndex((row) => row.includes(current));
    const row = rows[i];
    if (!row) return;
    let target: HTMLButtonElement | undefined;
    if (key === "ArrowLeft") target = row[row.indexOf(current) - 1];
    else if (key === "ArrowRight") target = row[row.indexOf(current) + 1];
    else if (key === "ArrowUp") target = rows[i - 1]?.[0];
    else if (key === "ArrowDown") target = rows[i + 1]?.[0];
    else if (key === "Home") target = rows[0]?.[0];
    else if (key === "End") target = this.props.rowSelector ? rows.at(-1)?.[0] : row.at(-1);
    else return;
    event.preventDefault();
    event.stopPropagation();
    target?.focus();
  };
}
