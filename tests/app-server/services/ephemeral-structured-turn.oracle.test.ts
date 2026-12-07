// @vitest-environment jsdom

import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ClientResponseByMethod } from "../../../src/app-server/connection/client";
import { appServerAgentMessageFixture as agentMessage, appServerCompletedTurnFixture as turn } from "../../support/app-server-records";
import { deferred } from "../../support/async";
import { definition } from "./ephemeral-structured-turn.model";
import { structuredTurnServer } from "./structured-turn-server";
import { agentDeltaNotification, completedItemNotification, turnCompletedNotification } from "./turn-notifications";

type TurnStartResponse = ClientResponseByMethod["turn/start"];

oracleProperty({
  ...definition,
  owns: ["src/app-server/services/ephemeral-structured-turn.ts"],
  async driver({ order }, observe) {
    const controller = new AbortController();
    const reply = deferred<TurnStartResponse>();
    const progress = vi.fn();
    const answer = agentMessage("answer", '{"ok":true}');
    const fake = structuredTurnServer();
    fake.rpc["turn/start"].mockImplementation(() => reply.promise);
    const running = fake.run({ signal: controller.signal, onProgress: progress });
    const outcome = Promise.allSettled([running]);
    await fake.structuredTurnStarted;
    for (const event of order) {
      switch (event) {
        case "reply":
          reply.resolve({ turn: turn([], { id: "turn", status: "inProgress" }) });
          break;
        case "completion":
          fake.emit(completedItemNotification("thread", "turn", answer));
          fake.emit(turnCompletedNotification("thread", turn([], { id: "turn", status: "completed" })));
          break;
        case "abort":
          controller.abort();
          fake.emit(agentDeltaNotification("thread", "turn", "late"));
          break;
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    const [result] = await outcome;
    if (!result) throw new Error("Missing result");
    observe("settled", {
      outcome: result.status === "fulfilled" ? [result.status, result.value] : [result.status, String(result.reason.message)],
      progress: progress.mock.calls,
      disconnects: fake.disconnect.mock.calls.length,
    });
  },
});
