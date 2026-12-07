// @vitest-environment jsdom
import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { RuntimeSettingsUpdateResult } from "../../../../../src/features/chat/application/runtime/settings-commands";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { deferred } from "../../../../support/async";
import { sessionFixture } from "../../support/state";
import { applySettingsNotification, runtimeCommandsFixture, settingsPortFixture } from "./settings-commands.fixture";
import { definition } from "./settings-confirmation.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/application/runtime/settings-commands.ts"],
  async driver({ ackFirst, afterMatch }, observe) {
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const sent = deferred<void>();
    const ack = deferred<RuntimeSettingsUpdateResult>();
    const port = settingsPortFixture({
      updateThreadSettings: vi.fn(() => {
        sent.resolve();
        return ack.promise;
      }),
    });
    try {
      const request = runtimeCommandsFixture(store, port, []).requestModel("requested");
      await sent.promise;
      if (ackFirst) {
        ack.resolve({ kind: "accepted" });
        await nextTurn();
      }
      applySettingsNotification(store, { model: "requested" });
      if (afterMatch === "reconnect") {
        store.send({ type: "connection.status-set", statusText: "Disconnected", phase: { kind: "disconnected", message: "Disconnected" } });
        store.send({ type: "connection.status-set", statusText: "Connected", phase: { kind: "connected" } });
      }
      if (afterMatch === "superseded") applySettingsNotification(store, { model: "other" });
      if (!ackFirst) ack.resolve({ kind: "accepted" });
      const accepted = await request;
      const { active, pending } = store.getSnapshot().context.runtime;
      observe("settled", { accepted, active: active.model, pending: pending.model });
    } finally {
      store.stop();
    }
  },
});
