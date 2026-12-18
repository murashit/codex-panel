import {
  type ButtonHTMLAttributes,
  type ComponentChildren,
  createContext,
  type HTMLAttributes,
  type Ref,
  type ComponentChild as UiNode,
} from "preact";
import { useContext, useLayoutEffect, useRef } from "preact/hooks";

export type IconRenderer = (element: HTMLElement, icon: string) => void;

const IconRendererContext = createContext<IconRenderer | null>(null);

export function IconRendererProvider({ renderer, children }: { renderer: IconRenderer; children: ComponentChildren }): UiNode {
  return <IconRendererContext.Provider value={renderer}>{children}</IconRendererContext.Provider>;
}

export type IconProps = Omit<HTMLAttributes<HTMLSpanElement>, "icon"> & {
  icon: string;
};

export function Icon({ icon, ...props }: IconProps): UiNode {
  const ref = useRef<HTMLSpanElement | null>(null);
  useRenderedIcon(ref, icon);
  return <span {...props} ref={ref} aria-hidden="true" />;
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes, "children"> {
  children?: never;
  icon: string;
  label: string;
  buttonRef?: Ref<HTMLButtonElement> | undefined;
  disabled?: boolean | undefined;
  type?: "button" | "submit" | "reset" | undefined;
}

export function IconButton({ icon, label, buttonRef, ...props }: IconButtonProps): UiNode {
  const ref = useRef<HTMLButtonElement | null>(null);
  useRenderedIcon(ref, icon);
  return (
    <button
      {...props}
      ref={(element) => {
        ref.current = element;
        assignRef(buttonRef, element);
      }}
      aria-label={label}
      type={props.type ?? "button"}
    />
  );
}

export function ToolbarIconButton({ className, ...props }: Omit<IconButtonProps, "className"> & { className?: string }): UiNode {
  return (
    <IconButton
      tabIndex={-1}
      {...props}
      className={["clickable-icon nav-action-button codex-panel-ui__toolbar-action", className].filter(Boolean).join(" ")}
    />
  );
}

function useRenderedIcon(ref: { readonly current: HTMLElement | null }, icon: string): void {
  const renderer = useContext(IconRendererContext);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.replaceChildren();
    element.dataset["icon"] = icon;
    renderer?.(element, icon);
  }, [icon, ref, renderer]);
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") {
    ref(value);
  } else if (ref) {
    ref.current = value;
  }
}
