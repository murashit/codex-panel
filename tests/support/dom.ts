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

export function composerSuggestionScrollFixture(metrics: {
  clientHeight: number;
  optionHeight: number;
  optionTop: number;
  scrollTop: number;
}): {
  container: HTMLElement;
  option: HTMLElement;
} {
  const container = document.createElement("div");
  const option = container.createDiv();

  Object.defineProperty(container, "clientHeight", { value: metrics.clientHeight, configurable: true });
  Object.defineProperty(option, "offsetHeight", { value: metrics.optionHeight, configurable: true });
  Object.defineProperty(option, "offsetTop", { value: metrics.optionTop, configurable: true });
  container.scrollTop = metrics.scrollTop;

  return { container, option };
}

export function popoutWindow(): Window {
  const frame = document.body.appendChild(document.createElement("iframe"));
  onTestFinished(() => frame.remove());
  if (!frame.contentWindow) throw new Error("Expected a popout window.");
  return frame.contentWindow;
}
