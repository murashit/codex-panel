// @vitest-environment jsdom
import { setImmediate as nextTurn } from "node:timers/promises";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import type { RuntimeSettingsUpdateResult } from "../../../../../src/features/chat/application/runtime/settings-commands";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { deferred } from "../../../../support/async";
import { sessionFixture } from "../../support/state";
import { applySettingsNotification, runtimeCommandsFixture, settingsPortFixture } from "./settings-commands.fixture";
import { expectedConfirmation } from "./settings-confirmation.model";

oracleProperty({
  id: "runtime.settings-confirmation",
  owns: ["src/features/chat/application/runtime/settings-commands.ts"],
  law: {
    statement:
      "An acknowledged change consumes its intent only if the connection has remained live and the latest settings still match when the caller resumes.",
    authority: "Thread settings confirmation and retry contract",
    limits:
      "One thread, one model change, and a notification burst with optional connection loss and restoration before or after acknowledgement.",
  },
  histories: [true, false].flatMap((ackFirst) =>
    (["superseded", "unchanged", "reconnect"] as const).map((afterMatch) => ({ ackFirst, afterMatch })),
  ),
  model: expectedConfirmation,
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
  check: (_, trace, expected) => differs("settled", "confirmation", trace, [{ checkpoint: "settled", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "transient match clears intent after ACK",
      law: "confirmation",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "settled", value: { accepted: true, active: "other", pending: { kind: "unchanged" } } }],
    },
  ],
});
