// @vitest-environment jsdom

import { oracleProperty } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import type { RuntimeSettingsUpdateResult } from "../../../../../src/features/chat/application/runtime/settings-commands";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { setRuntimeIntentValue } from "../../../../../src/features/chat/domain/runtime/intent";
import { deferred } from "../../../../support/async";
import { resumedThreadFixture } from "../../support/activation-event";
import { sessionFixture } from "../../support/state";
import { runtimeCommandsFixture, settingsPortFixture } from "./settings-commands.fixture";
import { definition } from "./settings-commands.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/application/runtime/settings-commands.ts"],
  async driver(outcome, observe) {
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const ack = deferred<RuntimeSettingsUpdateResult>();
    const port = settingsPortFixture({ updateThreadSettings: vi.fn().mockReturnValueOnce(ack.promise) });
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages);
    const request = commands.requestModel("gpt-5.5");
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenCalledWith("thread", { model: "gpt-5.5" }));

    store.send({ type: "active-thread.cleared" });
    store.send(resumedThreadFixture("thread"));
    store.send({ type: "runtime.pending-intent-patched", patch: { model: setRuntimeIntentValue("gpt-5.5") } });
    if (outcome === "failed") ack.reject(new Error("Old connection closed"));
    else ack.resolve({ kind: "accepted" });

    const settled = await request;
    const snapshot = store.getSnapshot();
    observe("late response", [
      settled,
      activeThreadId(snapshot),
      snapshot.context.runtime.active.model,
      snapshot.context.runtime.pending.model,
      messages,
    ]);
    store.stop();
  },
});
