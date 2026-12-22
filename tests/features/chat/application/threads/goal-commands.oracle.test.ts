/**
 * A successful goal save closes only the unchanged editor that submitted it.
 *
 * ```ts
 * commands.saveObjective("Draft A") // → a later Draft B stays open
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import type { EffectOutcome } from "../../../../../src/features/chat/application/effect-outcome";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { deferred } from "../../../../support/async";
import { sessionFixture } from "../../support/state";
import { completed, createGoalCommands, effectsFixture } from "./goal-commands.fixture";
import { definition } from "./goal-commands.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/application/threads/goal-commands.ts#startEditing",
    "src/features/chat/application/threads/goal-commands.ts#updateObjectiveDraft",
    "src/features/chat/application/threads/goal-commands.ts#closeEditor",
    "src/features/chat/application/threads/goal-commands.ts#saveObjective",
  ],
  async driver(scenario, observe) {
    const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const saving = deferred<EffectOutcome<void>>();
    const effects = effectsFixture({ setThreadGoal: vi.fn(() => saving.promise) });
    const commands = createGoalCommands({ sessionActor, effects, startThread: vi.fn(), addSystemMessage: vi.fn() });
    commands.startEditing("Draft A");
    const pending = commands.saveObjective("Draft A");
    await vi.waitFor(() => expect(effects.setThreadGoal).toHaveBeenCalledOnce());
    if (scenario === "edited") commands.updateObjectiveDraft("Draft B");
    if (scenario === "reopened") {
      commands.closeEditor();
      commands.startEditing("Draft A");
    }
    if (scenario === "rejected") saving.reject(new Error("Goal save failed"));
    else saving.resolve(scenario === "not started" ? { kind: "not-started" } : completed(undefined));
    const saved = await pending;

    observe("editor", {
      saved,
      writes: vi.mocked(effects.setThreadGoal).mock.calls,
      editor: sessionActor.getSnapshot().context.ui.goalEditor,
    });
    sessionActor.stop();
  },
});
