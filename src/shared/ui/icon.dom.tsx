import {
  type ButtonHTMLAttributes,
  type ComponentChildren,
  createContext,
  type MouseEventHandler,
  type Ref,
  type ComponentChild as UiNode,
} from "preact";
import { useContext, useLayoutEffect, useRef } from "preact/hooks";

export type IconRenderer = (element: HTMLElement, icon: string) => void;

const IconRendererContext = createContext<IconRenderer | null>(null);

export function IconRendererProvider({ renderer, children }: { renderer: IconRenderer; children: ComponentChildren }): UiNode {
  return <IconRendererContext.Provider value={renderer}>{children}</IconRendererContext.Provider>;
}

type IconProps = { icon: string; className: string } & (
  | { label: string }
  | { "aria-hidden": "true"; onMouseDown: MouseEventHandler<HTMLSpanElement> }
);

export function Icon(props: IconProps): UiNode {
  const ref = useRef<HTMLSpanElement | null>(null);
  useRenderedIcon(ref, props.icon);
  if ("label" in props) return <span className={props.className} ref={ref} role="img" aria-label={props.label} />;
  return <span className={props.className} ref={ref} aria-hidden="true" onMouseDown={props.onMouseDown} />;
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes, "children" | "title" | "aria-label"> {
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

function useRenderedIcon(ref: { readonly current: HTMLElement | null }, icon: string): void {
  const renderer = useContext(IconRendererContext);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.replaceChildren();
    element.dataset["icon"] = icon;
    renderer?.(element, icon);
  }, [icon, renderer, ref]);
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") {
    ref(value);
  } else if (ref) {
    ref.current = value;
  }
}
