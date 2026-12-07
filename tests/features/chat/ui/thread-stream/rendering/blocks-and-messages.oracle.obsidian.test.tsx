// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { expectPresent } from "../../../../../support/expect-present";
import { assistantDialogueFixture } from "../../../support/dialogue";
import { renderConversation } from "./blocks-and-messages.fixture";
import { definition } from "./blocks-and-messages.model";
import { setupThreadStreamRendering } from "./setup";

setupThreadStreamRendering();

oracleProperty({
  ...definition,
  owns: ["src/features/chat/ui/thread-stream/text.dom.tsx"],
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
});
