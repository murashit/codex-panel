// @vitest-environment jsdom
/**
 * A settings acknowledgement requires a live connection and a matching snapshot for every changed field.
 * Unconfirmed settings remain pending.
 *
 * ```ts
 * commands.requestModel("narrow") // → matching only the model cannot confirm a required effort change
 * ```
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type {
  RuntimeSettingsPort,
  RuntimeSettingsUpdateResult,
} from "../../../../../src/features/chat/application/runtime/settings-commands";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { deferred } from "../../../../support/async";
import { sessionFixture } from "../../support/state";
import { applySettingsNotification, modelFixture, runtimeCommandsFixture, settingsPortFixture } from "./settings-commands.fixture";
import { definition } from "./settings-confirmation.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/domain/runtime/state.ts#confirmRuntimeIntentState",
    "src/features/chat/domain/runtime/thread-settings-patch.ts#pendingRuntimeSettingsPatch",
    "src/features/chat/application/runtime/settings-commands.ts#requestModel",
    "src/features/chat/application/runtime/settings-commands.ts#applyPendingThreadSettings",
    "src/features/chat/application/state/transitions.ts#applyThreadSettings",
  ],
  async driver(history, observe) {
    if ("firstField" in history) {
      const actor = createChatSessionActor(
        sessionFixture({ activeThread: { id: "thread" }, runtime: { active: { model: "wide", reasoningEffort: "high" } } }),
      );
      const sent = deferred();
      const update = vi.fn<RuntimeSettingsPort["updateThreadSettings"]>(async () => {
        sent.resolve();
        return { kind: "accepted" } as const;
      });
      try {
        const commands = runtimeCommandsFixture(actor, settingsPortFixture({ updateThreadSettings: update }), [], {
          availableModels: [modelFixture("wide", "fast"), modelFixture("narrow", "fast", ["low", "medium"])],
        });
        let accepted = false;
        const pending = commands.requestModel("narrow").then((value) => {
          accepted = value;
        });
        await sent.promise;
        applySettingsNotification(actor, history.firstField === "model" ? { model: "narrow" } : { reasoningEffort: "medium" });
        await nextTurn();
        const prematurelyAccepted = accepted;
        applySettingsNotification(actor, { model: "narrow", reasoningEffort: "medium" });
        await pending;
        const { active } = actor.getSnapshot().context.runtime;
        observe("settled", {
          prematurelyAccepted,
          submitted: update.mock.calls.map(([, patch]) => patch),
          accepted,
          active: [active.model, active.reasoningEffort],
        });
      } finally {
        actor.stop();
      }
      return;
    }
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    if ("outcome" in history) {
      const messages: string[] = [];
      const modelUpdates: (string | null | undefined)[] = [];
      try {
        const port = settingsPortFixture({
          updateThreadSettings: async (_thread, patch) => {
            modelUpdates.push(patch.model);
            if (modelUpdates.length === 1)
              return history.outcome === "rejected" ? { kind: "rejected", message: "Restricted model" } : { kind: "unknown" };
            applySettingsNotification(store, { model: "requested" });
            return { kind: "accepted" };
          },
        });
        const commands = runtimeCommandsFixture(store, port, messages);
        await commands.requestModel("requested");
        const keptSelection = store.getSnapshot().context.runtime.pending.model.kind === "set";
        const explained = messages.some((message) =>
          history.outcome === "rejected" ? message.includes("Restricted model") : /retried/i.test(message),
        );
        observe("settled", { keptSelection, explained, appliedBeforeSending: await commands.applyPendingThreadSettings(), modelUpdates });
      } finally {
        store.stop();
      }
      return;
    }
    const { ackFirst, afterMatch } = history;
    const sent = deferred();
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
