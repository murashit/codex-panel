// @vitest-environment jsdom
/**
 * A private turn needs both start acceptance and completion before abort. Settlement closes its connection
 * once.
 *
 * ```ts
 * runEphemeralStructuredTurn(launch, options) // → early completion waits for the start reply
 * ```
 */
import { setImmediate as nextTask } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import type { ClientResponseByMethod } from "../../../src/app-server/connection/client";
import { appServerAgentMessageFixture as agentMessage, appServerCompletedTurnFixture as turn } from "../../support/app-server-records";
import { deferred } from "../../support/async";
import { definition } from "./ephemeral-structured-turn.model";
import { structuredTurnServer } from "./structured-turn-server";
import { agentDeltaNotification, completedItemNotification, turnCompletedNotification } from "./turn-notifications";

type TurnStartResponse = ClientResponseByMethod["turn/start"];

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/app-server/services/ephemeral-structured-turn.ts"],
  async driver({ order }, observe) {
    const controller = new AbortController();
    const reply = deferred<TurnStartResponse>();
    const progress: string[] = [];
    const answer = agentMessage("answer", '{"ok":true}');
    const fake = structuredTurnServer();
    fake.rpc["turn/start"].mockImplementation(() => reply.promise);
    const running = fake.run({
      signal: controller.signal,
      onProgress: (event) => progress.push(event.type === "agent-message-delta" ? event.delta : event.type),
    });
    let outcome: readonly unknown[] = ["pending"];
    void running.then(
      (value) => {
        outcome = ["fulfilled", value];
      },
      (error: unknown) => {
        outcome = ["rejected", error instanceof Error ? error.message : String(error)];
      },
    );
    await nextTask();
    observe("start requested", fake.rpc["turn/start"].mock.calls.length > 0);
    fake.emit(turnCompletedNotification("foreign thread", turn([agentMessage("other answer", "unrelated")])));
    fake.emit({
      method: "item/reasoning/textDelta",
      params: { threadId: "thread", turnId: "turn", itemId: "reasoning", contentIndex: 0, delta: "thinking" },
    });
    fake.emit(agentDeltaNotification("thread", "turn", "starting preview"));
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
      await nextTask();
      fake.emit(agentDeltaNotification("foreign thread", "turn", "unrelated preview"));
      if (event === "reply") fake.emit(agentDeltaNotification("thread", "foreign turn", "unrelated preview"));
      fake.emit(agentDeltaNotification("thread", "turn", "working preview"));
      observe(event, { outcome, progress: [...progress], disconnects: fake.disconnect.mock.calls.length });
    }
  },
});
