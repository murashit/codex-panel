import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import type { EffectOutcome } from "../../../../../src/features/chat/application/effect-outcome";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { deferred } from "../../../../support/async";
import { sessionFixture } from "../../support/state";
import { completed, createGoalCommands, effectsFixture } from "./goal-commands.fixture";
import { expectedHistory } from "./goal-commands.model";

oracleProperty({
  id: "goals.pending-save",
  owns: ["src/features/chat/application/threads/goal-commands.ts"],
  law: {
    statement:
      "A successful save closes only the editor that submitted an unchanged draft; later edits, reopened editors and failed saves keep their draft.",
    authority: "Goal editor save and retry contract",
    limits: "One save interrupted by an edit or a same-text reopen.",
  },
  histories: ["unchanged", "edited", "reopened", "failed"],
  model: expectedHistory,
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
  check: (_, trace, expected) => differs("editor", "save", trace, [{ checkpoint: "editor", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "save closes a newer editor",
      law: "save",
      history: { enumerated: 2 },
      corrupt: () => [{ checkpoint: "editor", value: null }],
    },
  ],
});
