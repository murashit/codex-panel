import { h, type ComponentChild as UiNode } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, vi } from "vitest";
import {
  type ChatThreadStreamScrollBinding,
  createChatThreadStreamScrollBinding,
} from "../../../../../src/features/chat/host/thread-stream/scroll-binding";
import { ThreadStreamFlowFrame } from "../../../../../src/features/chat/ui/thread-stream/flow-scroll";
import { renderUiRoot, unmountUiRoot } from "../../../../../src/shared/ui/preact-root.dom";

import { mockElementResize } from "../../../../support/dom";

export function setupFlowScroll() {
  beforeEach(() => {
    notifyResize = mockElementResize();
    animationFrameCallbacks = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      animationFrameCallbacks.push(callback);
      return animationFrameCallbacks.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    vi.stubGlobal("matchMedia", createTestMatchMedia(false));
  });
  afterEach(() => {
    for (const root of mountedRoots) unmountUiRoot(root);
    mountedRoots.length = 0;
    document.body.replaceChildren();
  });
}

interface CapturedScrollToOptions {
  top: number | undefined;
  behavior: ScrollBehavior | undefined;
}

const mountedRoots: HTMLElement[] = [];

export function renderFlowThreadStream(
  keys: readonly string[],
  heights: Record<string, number>,
  options: {
    blockNode?: (key: string) => UiNode;
    viewport?: { width: number; height: number };
  } = {},
): {
  controller: ChatThreadStreamScrollBinding;
  scrollViewport: HTMLElement;
  render: (nextKeys: readonly string[], nextHeights: Record<string, number>) => void;
  setHeights: (nextHeights: Record<string, number>) => void;
  resizeViewport: (nextViewport: { width: number; height: number }, beforeResize?: () => void) => void;
  blockElement: (key: string) => HTMLElement;
} {
  const parent = document.createElement("div");
  document.body.append(parent);
  mountedRoots.push(parent);
  const controller = createChatThreadStreamScrollBinding();
  let currentHeights = heights;
  let viewport = options.viewport ?? { width: 240, height: 100 };

  const render = (nextKeys: readonly string[], nextHeights: Record<string, number>) => {
    currentHeights = nextHeights;
    void act(() => {
      renderUiRoot(
        parent,
        h(ThreadStreamFlowFrame, {
          blocks: nextKeys.map((key) => ({ key })),
          scrollPortBinding: controller,
          renderBlockContent: (block) => options.blockNode?.(block.key) ?? h("div", null, block.key),
        }),
      );
    });
  };

  render(keys, heights);
  const scrollViewport = threadStreamViewport(parent);
  installFlowMetrics(
    scrollViewport,
    () => currentHeights,
    () => viewport,
  );

  return {
    controller,
    scrollViewport,
    render,
    setHeights(nextHeights) {
      currentHeights = nextHeights;
    },
    resizeViewport(nextViewport, beforeResize) {
      viewport = nextViewport;
      beforeResize?.();
      notifyResize(scrollViewport);
    },
    blockElement(key) {
      const element = parent.querySelector<HTMLElement>(`[data-codex-panel-block-key="${key}"]`);
      if (!element) throw new Error(`Missing block ${key}`);
      return element;
    },
  };
}

function threadStreamViewport(parent: HTMLElement): HTMLElement {
  const element = parent.querySelector<HTMLElement>(".codex-panel__thread-stream");
  if (!element) throw new Error("Expected thread stream viewport.");
  return element;
}

function installFlowMetrics(
  scrollViewport: HTMLElement,
  heights: () => Record<string, number>,
  viewport: () => { width: number; height: number },
): void {
  let scrollTop = scrollViewport.scrollTop;
  const blocks = () => Array.from(scrollViewport.querySelectorAll<HTMLElement>(".codex-panel__thread-stream-block"));
  const heightOf = (block: HTMLElement) => heights()[block.dataset["codexPanelBlockKey"] ?? ""] ?? 0;
  Object.defineProperties(scrollViewport, {
    clientHeight: { get: () => viewport().height, configurable: true },
    offsetHeight: { get: () => viewport().height, configurable: true },
    clientWidth: { get: () => viewport().width, configurable: true },
    offsetWidth: { get: () => viewport().width, configurable: true },
    scrollHeight: {
      get: () => blocks().reduce((total, block) => total + heightOf(block), 0),
      configurable: true,
    },
  });

  Object.defineProperty(scrollViewport, "scrollTop", {
    get: () => scrollTop,
    set: (value: number) => {
      const max = Math.max(0, scrollViewport.scrollHeight - scrollViewport.clientHeight);
      scrollTop = Math.max(0, Math.min(value, max));
    },
    configurable: true,
  });
  scrollViewport.scrollTop = scrollTop;

  scrollViewport.getBoundingClientRect = () => new DOMRect(0, 0, 240, viewport().height);
  for (const element of blocks()) {
    element.getBoundingClientRect = () => {
      const siblings = blocks();
      const preceding = siblings.slice(0, Math.max(0, siblings.indexOf(element)));
      const top = preceding.reduce((offset, block) => offset + heightOf(block), -scrollViewport.scrollTop);
      return new DOMRect(0, top, 240, heightOf(element));
    };
  }
}

export function installScrollToCapture(scrollViewport: HTMLElement): CapturedScrollToOptions[] {
  const calls: CapturedScrollToOptions[] = [];
  scrollViewport.scrollTo = ((optionsOrX?: ScrollToOptions | number, y?: number) => {
    const top = typeof optionsOrX === "number" ? y : optionsOrX?.top;
    const behavior = typeof optionsOrX === "number" ? undefined : optionsOrX?.behavior;
    calls.push({ top, behavior });
    if (top !== undefined) scrollViewport.scrollTop = top;
  }) as typeof scrollViewport.scrollTo;
  return calls;
}

let notifyResize: (target: Element) => void;

export let animationFrameCallbacks: FrameRequestCallback[] = [];

export function createTestMatchMedia(matches: boolean): typeof window.matchMedia {
  return ((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}
