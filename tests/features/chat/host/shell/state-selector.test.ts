import { describe, expect, it, onTestFinished, vi } from "vitest";
import { resumedThreadFixture } from "../../support/activation-event";
import { assistantDialogueFixture, userDialogueFixture } from "../../support/dialogue";
import { transcriptFromItems } from "../../support/transcript";
import { panelDisplay } from "./state-selector.fixture";

describe("panel display subscriptions", () => {
  it("updates the fork menu without republishing the stream layout or composer and toolbar controls", () => {
    const { actor, display } = panelDisplay();
    const answer = assistantDialogueFixture("answer", "Done", { turnId: "turn" });
    actor.send(
      resumedThreadFixture("thread", {
        model: "first",
        history: transcriptFromItems([userDialogueFixture("prompt", "Start", { turnId: "turn" }), answer]),
      }),
    );
    const stream = vi.fn();
    const composer = vi.fn();
    const toolbar = vi.fn();
    onTestFinished(display.stream.subscribe(stream));
    onTestFinished(display.composer.subscribe(composer));
    onTestFinished(display.toolbar.subscribe(toolbar));
    actor.send({ type: "ui.thread-stream-fork-menu-set", itemId: answer.id });
    expect(display.session.value.context.ui.forkMenuItemId).toBe(answer.id);
    for (const listener of [stream, composer, toolbar]) expect(listener).toHaveBeenCalledTimes(1);
    actor.send(resumedThreadFixture("next", { model: "updated" }));
    expect(composer).toHaveBeenLastCalledWith(expect.objectContaining({ active: expect.objectContaining({ model: "updated" }) }));
    expect(toolbar).toHaveBeenLastCalledWith(expect.objectContaining({ active: expect.objectContaining({ model: "updated" }) }));
    expect(stream).toHaveBeenLastCalledWith(expect.objectContaining({ activeThreadId: "next" }));
  });
});
