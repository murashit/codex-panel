// @vitest-environment jsdom
/**
 * Returning to a thread creates a new selection even when its requested model is unchanged.
 *
 * ```ts
 * commands.requestModel("gpt-5.5") // → the previous visit's late reply cannot settle this request
 * ```
 */
import { setImmediate as nextTask } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type {
  RuntimeSettingsPort,
  RuntimeSettingsUpdateResult,
} from "../../../../../src/features/chat/application/runtime/settings-commands";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { deferred } from "../../../../support/async";
import { resumeSession } from "../../support/activation-event";
import { sessionFixture } from "../../support/state";
import { applySettingsNotification, runtimeCommandsFixture, settingsPortFixture } from "./settings-commands.fixture";
import { definition } from "./settings-commands.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/application/runtime/settings-commands.ts#requestModel"],
  async driver(outcome, observe) {
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const first = deferred<RuntimeSettingsUpdateResult>(),
      next = deferred<RuntimeSettingsUpdateResult>();
    const firstSent = deferred(),
      nextSent = deferred();
    const updateThreadSettings = vi
      .fn<RuntimeSettingsPort["updateThreadSettings"]>()
      .mockImplementationOnce(() => {
        firstSent.resolve();
        return first.promise;
      })
      .mockImplementationOnce(() => {
        nextSent.resolve();
        return next.promise;
      });
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, settingsPortFixture({ updateThreadSettings }), messages);
    try {
      const old = commands.requestModel("gpt-5.5");
      await firstSent.promise;
      store.send({ type: "active-thread.cleared" });
      resumeSession(store, "thread");
      const current = commands.requestModel("gpt-5.5");

      if (outcome === "failed") first.reject(new Error("Old connection closed"));
      else if (outcome === "rejected") first.resolve({ kind: "rejected", message: "Old selection refused" });
      else first.resolve({ kind: "accepted" });
      await Promise.race([nextSent.promise, current]);
      applySettingsNotification(store, { model: "gpt-5.5" });
      const newSettled = await Promise.race([current.then(() => true), nextTask(false)]);
      observe("old reply and current notification", { oldAccepted: await old, newSettled, notices: [...messages] });
      next.resolve({ kind: "accepted" });
      observe("current reply", {
        newAccepted: await current,
        writes: updateThreadSettings.mock.calls.map(([thread, patch]) => [thread, patch.model]),
        notices: [...messages],
      });
    } finally {
      store.stop();
    }
  },
});
