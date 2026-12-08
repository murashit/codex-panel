// @vitest-environment jsdom

import { oracleProperty } from "@tanstack/oracles";
import type { ClientResponseByMethod } from "../../../src/app-server/connection/client";
import { appServerAgentMessageFixture as agentMessage, appServerCompletedTurnFixture as turn } from "../../support/app-server-records";
import { deferred } from "../../support/async";
import { definition } from "./structured-output.model";
import { structuredTurnServer } from "./structured-turn-server";
import { completedItemNotification, turnCompletedNotification } from "./turn-notifications";

type TurnStartResponse = ClientResponseByMethod["turn/start"];

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/app-server/services/ephemeral-structured-turn.ts"],
  async driver({ entries, completionFirst }, observe) {
    const items = entries.map(({ kind, text }, i) =>
      kind === "agent" ? agentMessage(String(i), text) : { type: "plan" as const, id: String(i), text },
    );
    for (const streamed of [true, false]) {
      const fake = structuredTurnServer();
      const reply = deferred<TurnStartResponse>();
      fake.rpc["turn/start"].mockReturnValue(reply.promise);
      const controller = new AbortController();
      let result: unknown = { pending: true };
      void fake.run({ signal: controller.signal }).then(
        (value) => {
          result = value;
        },
        () => {
          result = { failed: true };
        },
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      const acknowledge = () => reply.resolve({ turn: turn([], { status: "inProgress" }) });
      if (!completionFirst) {
        acknowledge();
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      if (streamed) {
        for (const entry of items) fake.emit(completedItemNotification("thread", "turn", entry));
      }
      fake.emit(completedItemNotification("unrelated", "turn", agentMessage("foreign", "foreign answer")));
      fake.emit(turnCompletedNotification("thread", turn(streamed ? [] : items)));
      if (completionFirst) acknowledge();

      await new Promise<void>((resolve) => setImmediate(resolve));
      observe(streamed ? "streamed" : "snapshot", result);
      controller.abort();
    }
  },
});
