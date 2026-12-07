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
  owns: ["src/features/chat/application/threads/goal-commands.ts"],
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
    saving.resolve(scenario === "failed" ? { kind: "not-started" } : completed(undefined));
    await pending;

    observe("editor", sessionActor.getSnapshot().context.ui.goalEditor);
    sessionActor.stop();
  },
});
