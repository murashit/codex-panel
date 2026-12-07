// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { act } from "preact/test-utils";
import { installObsidianDomShims } from "../../../../support/dom";
import { installScrollToCapture, renderFlowThreadStream, setupFlowScroll } from "./flow-scroll.fixture";
import { definition } from "./flow-scroll.model";

installObsidianDomShims();

setupFlowScroll();

oracleProperty({
  ...definition,
  owns: ["src/features/chat/ui/thread-stream/flow-scroll.ts"],
  async driver(history, observe) {
    const { height, pinned } = history;
    const { controller, scrollViewport, render } = renderFlowThreadStream(["first"], { first: 300 });
    const calls = installScrollToCapture(scrollViewport);
    const position = () => [scrollViewport.scrollTop, calls.some(({ behavior }) => behavior === "smooth")];
    act(() => controller.showLatest());
    observe("pinned", position());
    if (!pinned) {
      scrollViewport.scrollTop = 80;
      scrollViewport.dispatchEvent(new Event("scroll"));
    }
    render(["first", "second"], { first: 300, second: height });
    observe("append", position());
  },
});
