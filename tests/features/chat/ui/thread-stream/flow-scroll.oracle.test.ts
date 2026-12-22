// @vitest-environment jsdom
/**
 * A pinned viewport follows new content. A reader who scrolls back keeps the same line in view as history
 * changes.
 *
 * ```ts
 * controller.showLatest() // → the viewport follows subsequent appends
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { act } from "preact/test-utils";
import { installObsidianDomShims } from "../../../../support/dom";
import { installScrollToCapture, renderFlowThreadStream, setupFlowScroll } from "./flow-scroll.fixture";
import { definition } from "./flow-scroll.model";

installObsidianDomShims();

setupFlowScroll();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/ui/thread-stream/flow-scroll.ts"],
  async driver(history, observe) {
    if (history.kind === "last page") {
      const { blockElement, scrollViewport, render } = renderFlowThreadStream(["history-bar", "current", "last"], {
        "history-bar": 40,
        current: 180,
        last: 200,
      });
      const readingPosition = () => blockElement("current").getBoundingClientRect().top - scrollViewport.getBoundingClientRect().top;
      scrollViewport.scrollTop = 68;
      scrollViewport.dispatchEvent(new Event("scroll"));
      observe("reading the current response", readingPosition());
      render(["older", "current", "last"], { "history-bar": 40, older: history.height, current: 180, last: 200 });
      observe("after the final page of older history", readingPosition());
      return;
    }
    const { height, pinned } = history;
    const { controller, scrollViewport, render } = renderFlowThreadStream(["first"], { first: 300 });
    installScrollToCapture(scrollViewport);
    void act(() => controller.showLatest());
    observe("pinned", scrollViewport.scrollTop);
    if (!pinned) {
      scrollViewport.scrollTop = 80;
      scrollViewport.dispatchEvent(new Event("scroll"));
    }
    render(["first", "second"], { first: 300, second: height });
    observe("append", scrollViewport.scrollTop);
  },
});
