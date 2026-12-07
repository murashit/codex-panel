import { beforeEach, onTestFinished, vi } from "vitest";

import { installObsidianElementHelpers, type ObsidianElementOptions } from "./obsidian-dom";

export function installObsidianDomShims(): void {
  beforeEach(() => {
    installObsidianElementHelpers();
    const prototype = HTMLElement.prototype;
    const originalScroll = Object.getOwnPropertyDescriptor(prototype, "scrollIntoView");
    prototype.scrollIntoView = vi.fn();
    vi.stubGlobal("createDiv", (options: ObsidianElementOptions = {}) => document.body.createDiv(options));
    return () => {
      if (originalScroll) Object.defineProperty(prototype, "scrollIntoView", originalScroll);
      else Reflect.deleteProperty(prototype, "scrollIntoView");
    };
  });
}

export function topLevelDetailsSummaries(element: HTMLElement): (string | null)[] {
  const candidates = [element, ...element.children];
  return candidates
    .filter((child): child is HTMLDetailsElement => child instanceof HTMLDetailsElement)
    .map((details) => details.querySelector("summary")?.textContent ?? null);
}

export function textContents(element: ParentNode, selector: string): (string | null)[] {
  return [...element.querySelectorAll(selector)].map((node) => node.textContent);
}

export function changeInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const valueDescriptor = Object.getOwnPropertyDescriptor(prototype, "value");
  if (!valueDescriptor?.set) throw new Error("Missing input value setter");
  valueDescriptor.set.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function mockElementResize(): (target: Element) => void {
  const resizeObservers = new Set<TestResizeObserver>();
  class TestResizeObserver implements ResizeObserver {
    private readonly targets = new Set<Element>();

    constructor(private readonly callback: ResizeObserverCallback) {}

    observe(target: Element): void {
      this.targets.add(target);
      resizeObservers.add(this);
    }

    unobserve(target: Element): void {
      this.targets.delete(target);
    }

    disconnect(): void {
      this.targets.clear();
      resizeObservers.delete(this);
    }

    notify(target: Element): void {
      if (this.targets.has(target)) this.callback([], this);
    }
  }
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  return (target) => {
    for (const observer of resizeObservers) observer.notify(target);
  };
}

export function popoutWindow(): Window {
  const frame = document.body.appendChild(document.createElement("iframe"));
  onTestFinished(() => frame.remove());
  if (!frame.contentWindow) throw new Error("Expected a popout window.");
  return frame.contentWindow;
}
