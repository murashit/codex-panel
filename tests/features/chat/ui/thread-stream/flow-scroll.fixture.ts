import { h, type ComponentChild as UiNode } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, vi } from "vitest";
import {
  type ChatThreadStreamScrollBinding,
  createChatThreadStreamScrollBinding,
} from "../../../../../src/features/chat/host/thread-stream/scroll-binding";
import { ThreadStreamFlowFrame } from "../../../../../src/features/chat/ui/thread-stream/flow-scroll";
import { renderUiRoot, unmountUiRoot } from "../../../../../src/shared/ui/preact-root.dom";

export function setupFlowScroll() {
  beforeEach(() => {
    resizeObservers.clear();
    animationFrameCallbacks = [];
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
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
  resizeViewport: (nextViewport: { width: number; height: number }) => void;
  blockElement: (key: string) => HTMLElement;
} {
  const parent = document.createElement("div");
  document.body.append(parent);
  mountedRoots.push(parent);
  const controller = createChatThreadStreamScrollBinding();
  let currentHeights = heights;
  let currentKeys = keys;
  let viewport = options.viewport ?? { width: 240, height: 100 };

  const render = (nextKeys: readonly string[], nextHeights: Record<string, number>) => {
    currentKeys = nextKeys;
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
    () => currentKeys,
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
    resizeViewport(nextViewport) {
      viewport = nextViewport;
      for (const observer of resizeObservers) observer.notify(scrollViewport);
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
  keys: () => readonly string[],
  heights: () => Record<string, number>,
  viewport: () => { width: number; height: number },
): void {
  const initialScrollTop = scrollViewport.scrollTop;
  Object.defineProperties(scrollViewport, {
    clientHeight: { get: () => viewport().height, configurable: true },
    offsetHeight: { get: () => viewport().height, configurable: true },
    clientWidth: { get: () => viewport().width, configurable: true },
    offsetWidth: { get: () => viewport().width, configurable: true },
    scrollHeight: {
      get: () => keys().reduce((total, key) => total + (heights()[key] ?? 0), 0),
      configurable: true,
    },
  });

  Object.defineProperty(scrollViewport, "scrollTop", {
    get: () => viewportScrollTop.get(scrollViewport) ?? 0,
    set: (value: number) => {
      const max = Math.max(0, scrollViewport.scrollHeight - scrollViewport.clientHeight);
      viewportScrollTop.set(scrollViewport, Math.max(0, Math.min(value, max)));
    },
    configurable: true,
  });
  scrollViewport.scrollTop = initialScrollTop;

  scrollViewport.getBoundingClientRect = () => blockRect(0, viewport().height);
  Array.from(scrollViewport.querySelectorAll<HTMLElement>(".codex-panel__thread-stream-block")).forEach((element) => {
    installBlockRect(element, scrollViewport, heights);
  });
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

const viewportScrollTop = new WeakMap<HTMLElement, number>();

const resizeObservers = new Set<TestResizeObserver>();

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

function installBlockRect(element: HTMLElement, scrollViewport: HTMLElement, heights: () => Record<string, number>): void {
  element.getBoundingClientRect = () => {
    const key = element.dataset["codexPanelBlockKey"] ?? "";
    const siblings = Array.from(scrollViewport.querySelectorAll<HTMLElement>(".codex-panel__thread-stream-block"));
    const index = siblings.indexOf(element);
    const top = siblings
      .slice(0, Math.max(0, index))
      .reduce((total, candidate) => total + (heights()[candidate.dataset["codexPanelBlockKey"] ?? ""] ?? 0), -scrollViewport.scrollTop);
    return blockRect(top, heights()[key] ?? 0);
  };
}

function blockRect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    right: 240,
    bottom: top + height,
    left: 0,
    width: 240,
    height,
    toJSON: () => ({}),
  };
}
