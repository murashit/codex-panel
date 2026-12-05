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

export type ToolbarIconActionProps = Omit<HTMLAttributes<HTMLDivElement>, "className"> & {
  icon: string;
  label: string;
  actionRef?: Ref<HTMLDivElement> | undefined;
  className?: string | undefined;
  disabled?: boolean | undefined;
};

export function ToolbarIconAction({ icon, label, actionRef, className, disabled, onClick, ...props }: ToolbarIconActionProps): UiNode {
  const ref = useRef<HTMLDivElement | null>(null);
  useRenderedIcon(ref, icon);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useAriaPropsSupportedByRole lint/a11y/useKeyWithClickEvents: Obsidian-style toolbar actions are pointer-first div elements with aria-label tooltips.
    <div
      {...props}
      ref={(element) => {
        ref.current = element;
        assignRef(actionRef, element);
      }}
      className={[className, disabled ? "is-disabled" : ""].filter(Boolean).join(" ")}
      aria-label={label}
      onClick={disabled ? undefined : onClick}
    />
  );
}

function useRenderedIcon(ref: { readonly current: HTMLElement | null }, icon: string): void {
  const renderer = useContext(IconRendererContext);
  // biome-ignore lint/correctness/useExhaustiveDependencies(ref.current): the ref object is stable; icon and renderer changes drive repainting its current element.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.replaceChildren();
    element.dataset["icon"] = icon;
    renderer?.(element, icon);
  }, [icon, renderer]);
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") {
    ref(value);
  } else if (ref) {
    ref.current = value;
  }
}
