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
    const { parent, render, actions } = renderConversation([
      assistantDialogueFixture("a1", "First answer", { turnId: "turn-1" }),
      assistantDialogueFixture("a2", "Second answer", { turnId: "turn-2" }),
    ]);
    const answer = (id: string) => expectPresent(parent.querySelector(`[data-codex-panel-block-key="item:${id}"]`));
    const click = (id: string, label: string) => {
      expectPresent(answer(id).querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)).click();
      render();
    };
    const snapshot = (checkpoint: string, id: string) =>
      observe(checkpoint, [
        !!answer(id).querySelector('[aria-label="Fork and archive"]'),
        [...vi.mocked(actions.forkThreadFromTurn).mock.calls],
      ]);

    click("a1", "Fork from here");
    snapshot("open", "a1");
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    render();
    snapshot("dismissed", "a1");
    for (const [id, archive] of [
      ["a1", history],
      ["a2", !history],
    ] as const) {
      click(id, "Fork from here");
      click(id, archive ? "Fork and archive" : "Fork");
      snapshot("chosen", id);
    }
  },
});
