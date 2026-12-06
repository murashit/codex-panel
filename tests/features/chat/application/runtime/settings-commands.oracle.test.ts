// @vitest-environment jsdom

import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import type { RuntimeSettingsUpdateResult } from "../../../../../src/features/chat/application/runtime/settings-commands";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { setRuntimeIntentValue } from "../../../../../src/features/chat/domain/runtime/intent";
import { deferred } from "../../../../support/async";
import { resumedThreadFixture } from "../../support/activation-event";
import { sessionFixture } from "../../support/state";
import { runtimeCommandsFixture, settingsPortFixture } from "./settings-commands.fixture";
import { expectedHistory } from "./settings-commands.model";

oracleProperty({
  id: "runtime.intent-ownership",
  owns: ["src/features/chat/application/runtime/settings-commands.ts"],
  law: {
    statement: "A reply for a retired incarnation cannot settle a newer settings intent, even after returning to the same thread.",
    authority: "docs/design.md — runtime context ownership",
    limits: "Late success and rejection after returning to the same ID.",
  },
  histories: ["accepted", "failed"],
  model: expectedHistory,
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
  check: (_, trace, expected) => differs("late response", "intent", trace, [{ checkpoint: "late response", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "older reply clears the new intent",
      law: "intent",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "late response", value: [false, "thread", null, { kind: "unchanged" }, []] }],
    },
  ],
});
