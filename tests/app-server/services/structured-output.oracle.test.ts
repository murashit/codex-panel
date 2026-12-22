// @vitest-environment jsdom
/**
 * A structured result uses the last nonblank final or legacy answer. Neither commentary nor a partial
 * answer can replace it.
 *
 * ```ts
 * lastAgentMessageText([finalAnswer, commentary]) // → the final answer's text
 * ```
 */
import { setImmediate as nextTask } from "node:timers/promises";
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
  owns: ["src/app-server/services/ephemeral-structured-turn.ts", "src/app-server/protocol/turn.ts#lastAgentMessageText"],
  async driver({ entries, completionFirst }, observe) {
    const phase = { final: "final_answer", legacy: null, commentary: "commentary", partial: "partial_answer" } as const;
    const items = entries.map(({ kind, text }, i) =>
      kind === "plan" ? { type: "plan" as const, id: String(i), text } : agentMessage(String(i), text, { phase: phase[kind] }),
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
      await nextTask();
      const acknowledge = () => reply.resolve({ turn: turn([], { status: "inProgress", itemsView: "notLoaded" }) });
      if (!completionFirst) {
        acknowledge();
        await nextTask();
      }
      if (streamed) {
        for (const entry of items) fake.emit(completedItemNotification("thread", "turn", entry));
      }
      fake.emit(completedItemNotification("unrelated", "turn", agentMessage("foreign", "foreign answer")));
      fake.emit(turnCompletedNotification("thread", turn(streamed ? [] : items, { itemsView: streamed ? "notLoaded" : "full" })));
      if (completionFirst) acknowledge();

      await nextTask();
      observe(streamed ? "streamed" : "snapshot", result);
      controller.abort();
    }
  },
});
