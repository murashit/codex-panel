// @vitest-environment jsdom
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { act } from "preact/test-utils";
import { installObsidianDomShims } from "../../../../support/dom";
import { installScrollToCapture, renderFlowThreadStream, setupFlowScroll } from "./flow-scroll.fixture";
import { expectedHistory } from "./flow-scroll.model";

installObsidianDomShims();

setupFlowScroll();

oracleProperty({
  id: "stream.viewport",
  owns: ["src/features/chat/ui/thread-stream/flow-scroll.ts"],
  law: {
    statement: "A pinned reader follows new content; scrolling away preserves the reading position.",
    authority: "docs/design.md — preserve the reader’s place",
    limits: "Two append heights and both reading modes.",
  },
  histories: [120, 180].flatMap((height) => [true, false].map((pinned) => ({ height, pinned }))),
  model: expectedHistory,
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
  check: (_, trace, expected) => differs("trace", "stream.viewport", trace, expected) ?? pass,
  calibrations: [
    {
      name: "unpinned reader forced to bottom",
      law: "stream.viewport",
      history: { enumerated: 1 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "append", value: [320, false] }],
    },
  ],
});
