// @vitest-environment jsdom
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import { expectPresent } from "../../../../../support/expect-present";
import { assistantDialogueFixture } from "../../../support/dialogue";
import { renderConversation } from "./blocks-and-messages.fixture";
import { expectedHistory } from "./blocks-and-messages.model";
import { setupThreadStreamRendering } from "./setup";

setupThreadStreamRendering();

oracleProperty({
  id: "stream.fork-menu",
  owns: ["src/features/chat/ui/thread-stream/text.dom.tsx"],
  law: {
    statement:
      "An open fork menu replaces copy. Outside dismissal sends nothing; each committed choice forks the selected turn exactly once.",
    authority: "Thread stream fork actions",
    limits: "Open, dismiss and reopen with both fork choices in both orders.",
  },
  histories: [true, false],
  model: expectedHistory,
  async driver(history, observe) {
    const { parent, render, actions } = renderConversation([assistantDialogueFixture("a1", "answer", { turnId: "turn-1" })]);
    const button = (label: string) => expectPresent(parent.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`));
    const openMenu = () => {
      button("Fork from here").click();
      render();
    };

    const snapshot = (label: string) =>
      observe(label, [
        !!parent.querySelector('[aria-label="Copy message"]'),
        !!parent.querySelector('[aria-label="Fork and archive"]'),
        vi.mocked(actions.forkThreadFromTurn).mock.calls,
      ]);
    snapshot("initial");
    openMenu();
    snapshot("open");
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    render();
    snapshot("dismissed");
    for (const archive of [history, !history]) {
      openMenu();
      button(archive ? "Fork and archive" : "Fork").click();
      render();
      snapshot("chosen");
    }
  },
  check: (_, trace, expected) => differs("trace", "stream.fork-menu", trace, expected) ?? pass,
  calibrations: [
    {
      name: "dismissal dispatches a fork",
      law: "stream.fork-menu",
      history: { enumerated: 0 },
      corrupt: (t) =>
        t.map((entry) => (entry.checkpoint === "dismissed" ? { ...entry, value: [true, false, [["thread", "turn-1", false]]] } : entry)),
    },
  ],
});
