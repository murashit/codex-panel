// @vitest-environment jsdom
import { h } from "preact";
import { act } from "preact/test-utils";
import { describe, expect, it, vi } from "vitest";
import { THREAD_STREAM_CONTENT_RENDERED_EVENT } from "../../../../../src/features/chat/ui/thread-stream/content-rendered-event.dom";
import { installObsidianDomShims } from "../../../../support/dom";
import {
  animationFrameCallbacks,
  createTestMatchMedia,
  installScrollToCapture,
  renderFlowThreadStream,
  setupFlowScroll,
} from "./flow-scroll.fixture";

installObsidianDomShims();

describe("thread stream flow scrolling", () => {
  setupFlowScroll();

  it("preserves the visible block when older history is prepended", () => {
    const { scrollViewport, render } = renderFlowThreadStream(["first", "second"], { first: 300, second: 300 });
    scrollViewport.scrollTop = 320;
    scrollViewport.dispatchEvent(new Event("scroll"));

    render(["older", "first", "second"], { older: 180, first: 300, second: 300 });

    expect(scrollViewport.scrollTop).toBe(500);
  });

  it("preserves the visible block when older history is inserted after the history bar", () => {
    const { scrollViewport, render } = renderFlowThreadStream(["history-bar", "current", "next"], {
      "history-bar": 40,
      current: 300,
      next: 300,
    });
    scrollViewport.scrollTop = 80;
    scrollViewport.dispatchEvent(new Event("scroll"));

    render(["history-bar", "older", "current", "next"], {
      "history-bar": 40,
      older: 180,
      current: 300,
      next: 300,
    });

    expect(scrollViewport.scrollTop).toBe(260);
  });

  it("does not force the end when delayed content changes while the user is reading", () => {
    const { scrollViewport, blockElement, setHeights } = renderFlowThreadStream(["first", "second", "third"], {
      first: 300,
      second: 300,
      third: 300,
    });
    scrollViewport.scrollTop = 360;
    scrollViewport.dispatchEvent(new Event("scroll"));

    setHeights({ first: 500, second: 300, third: 300 });
    void act(() => {
      blockElement("first").dispatchEvent(new Event(THREAD_STREAM_CONTENT_RENDERED_EVENT, { bubbles: true }));
    });

    expect(scrollViewport.scrollTop).toBe(360);
  });

  it.each([
    { position: "at the end", before: 200, after: 240 },
    { position: "reading history", before: 80, after: 80 },
  ])("keeps the reader's position when the viewport shrinks while $position", ({ before, after }) => {
    const { scrollViewport, resizeViewport } = renderFlowThreadStream(["item"], { item: 300 });
    flushAnimationFrame();
    scrollViewport.scrollTop = before;
    scrollViewport.dispatchEvent(new Event("scroll"));

    resizeViewport({ width: 240, height: 60 });
    flushAnimationFrame();

    expect(scrollViewport.scrollTop).toBe(after);
  });

  it.each([
    { top: 200, expected: 240 },
    { top: 219, expected: 240 },
    { top: 175, expected: 175 },
  ])("handles scroll to $top before the composer resize notification", ({ top, expected }) => {
    const { scrollViewport, resizeViewport } = renderFlowThreadStream(["item"], { item: 300 });
    resizeViewport({ width: 240, height: 100 });
    flushAnimationFrame();
    scrollViewport.scrollTop = 200;
    scrollViewport.dispatchEvent(new Event("scroll"));

    resizeViewport({ width: 240, height: 60 }, () => {
      scrollViewport.scrollTop = top;
      scrollViewport.dispatchEvent(new Event("scroll"));
    });
    expect(scrollViewport.scrollTop).toBe(expected);
    flushAnimationFrame();
    expect(scrollViewport.scrollTop).toBe(expected);
  });

  it("keeps hidden thread streams pinned when the viewport size returns", () => {
    const restoreInitialMetrics = installThreadStreamViewportPrototypeMetrics({ scrollHeight: 600, viewport: { width: 0, height: 0 } });
    const { scrollViewport, resizeViewport } = renderFlowThreadStream(
      ["first", "second"],
      { first: 300, second: 300 },
      {
        viewport: { width: 0, height: 0 },
      },
    );
    restoreInitialMetrics();

    expect(scrollViewport.scrollTop).toBe(600);

    resizeViewport({ width: 240, height: 100 });
    flushAnimationFrame();

    expect(scrollViewport.scrollTop).toBe(500);
  });

  it("does not double-adjust when the browser anchors a prepended block before effects run", () => {
    let nativeAnchoringApplied = false;
    const { scrollViewport, render } = renderFlowThreadStream(
      ["first", "second"],
      { first: 300, second: 300 },
      {
        blockNode(key) {
          if (key !== "older") return h("div", null, key);
          return h("div", {
            ref(element: HTMLDivElement | null) {
              if (!element || nativeAnchoringApplied) return;
              nativeAnchoringApplied = true;
              const viewport = element.closest<HTMLElement>(".codex-panel__thread-stream");
              if (viewport) viewport.scrollTop += 180;
            },
          });
        },
      },
    );
    scrollViewport.scrollTop = 320;
    scrollViewport.dispatchEvent(new Event("scroll"));

    render(["older", "first", "second"], { older: 180, first: 300, second: 300 });

    expect(scrollViewport.scrollTop).toBe(500);
  });

  it("returns to the DOM scroll end after delayed stream content renders while pinned", () => {
    const { controller, scrollViewport, blockElement, setHeights } = renderFlowThreadStream(["item"], { item: 300 });
    void act(() => {
      controller.showLatest();
    });
    expect(scrollViewport.scrollTop).toBe(200);

    setHeights({ item: 420 });
    void act(() => {
      blockElement("item").dispatchEvent(new Event(THREAD_STREAM_CONTENT_RENDERED_EVENT, { bubbles: true }));
    });

    expect(scrollViewport.scrollTop).toBe(320);
  });

  it("scrolls by composer text-line and page commands", () => {
    const { controller, scrollViewport, scrollCalls } = composerScrollFixture();

    void act(() => {
      controller.scrollFromComposer({ kind: "scroll-by", amount: "text-lines", direction: -1 });
    });
    expect(scrollViewport.scrollTop).toBe(160);
    expect(scrollCalls).toEqual([{ top: 160, behavior: "smooth" }]);

    void act(() => {
      controller.scrollFromComposer({ kind: "scroll-by", amount: "page", direction: 1 });
    });
    expect(scrollViewport.scrollTop).toBe(240);
    expect(scrollCalls).toEqual([
      { top: 160, behavior: "smooth" },
      { top: 240, behavior: "smooth" },
    ]);
  });

  it.each([
    {
      name: "reduced-motion text-line scrolling",
      reducedMotion: true,
      command: { kind: "scroll-by", amount: "text-lines", direction: -1 },
      expectedTop: 160,
    },
    {
      name: "repeated text-line scrolling",
      reducedMotion: false,
      command: { kind: "scroll-by", amount: "text-lines", direction: -1, repeated: true },
      expectedTop: 160,
    },
    {
      name: "repeated page scrolling",
      reducedMotion: false,
      command: { kind: "scroll-by", amount: "page", direction: 1, repeated: true },
      expectedTop: 320,
    },
  ] as const)("scrolls instantly for $name", ({ reducedMotion, command, expectedTop }) => {
    if (reducedMotion) vi.stubGlobal("matchMedia", createTestMatchMedia(true));
    const { controller, scrollViewport, scrollCalls } = composerScrollFixture();

    void act(() => {
      controller.scrollFromComposer(command);
    });

    expect(scrollViewport.scrollTop).toBe(expectedTop);
    expect(scrollCalls).toEqual([]);
  });

  it("scrolls to stream edges from composer commands", () => {
    const { controller, scrollViewport, scrollCalls } = composerScrollFixture();

    void act(() => {
      controller.scrollFromComposer({ kind: "scroll-to", edge: "start" });
    });
    expect(scrollViewport.scrollTop).toBe(0);
    expect(scrollCalls).toEqual([{ top: 0, behavior: "smooth" }]);

    void act(() => {
      controller.scrollFromComposer({ kind: "scroll-to", edge: "end" });
    });
    expect(scrollViewport.scrollTop).toBe(500);
    expect(scrollCalls).toEqual([
      { top: 0, behavior: "smooth" },
      { top: 500, behavior: "smooth" },
    ]);
  });
});

function composerScrollFixture() {
  const { controller, scrollViewport } = renderFlowThreadStream(["first", "second"], { first: 300, second: 300 });
  const scrollCalls = installScrollToCapture(scrollViewport);
  scrollViewport.style.lineHeight = "20px";
  scrollViewport.scrollTop = 240;
  scrollViewport.dispatchEvent(new Event("scroll"));
  return { controller, scrollViewport, scrollCalls };
}

function flushAnimationFrame(): void {
  const callbacks = animationFrameCallbacks.splice(0);
  void act(() => {
    for (const callback of callbacks) callback(0);
  });
}

function installThreadStreamViewportPrototypeMetrics(metrics: {
  scrollHeight: number;
  viewport: { width: number; height: number };
}): () => void {
  const getters = {
    scrollHeight: () => metrics.scrollHeight,
    clientHeight: () => metrics.viewport.height,
    clientWidth: () => metrics.viewport.width,
    offsetHeight: () => metrics.viewport.height,
    offsetWidth: () => metrics.viewport.width,
  };
  const restorations = Object.entries(getters).map(([property, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, property);
    Object.defineProperty(HTMLElement.prototype, property, {
      get() {
        return this instanceof HTMLElement && this.classList.contains("codex-panel__thread-stream") ? value() : 0;
      },
      configurable: true,
    });
    return () => {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, property, descriptor);
      else Reflect.deleteProperty(HTMLElement.prototype, property);
    };
  });

  return () => {
    for (const restore of restorations) restore();
  };
}
