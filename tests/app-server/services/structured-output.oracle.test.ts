// @vitest-environment jsdom

import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { ClientResponseByMethod } from "../../../src/app-server/connection/client";
import { appServerAgentMessageFixture as agentMessage, appServerCompletedTurnFixture as turn } from "../../support/app-server-records";
import { deferred } from "../../support/async";
import { expectedAnswer } from "./structured-output.model";
import { structuredTurnServer } from "./structured-turn-server";
import { completedItemNotification, turnCompletedNotification } from "./turn-notifications";

type TurnStartResponse = ClientResponseByMethod["turn/start"];
const entry = fc.record({ kind: fc.constantFrom("agent", "plan"), text: fc.string() });
oracleProperty({
  id: "rpc.structured-result",
  owns: ["src/app-server/services/ephemeral-structured-turn.ts"],
  law: {
    statement:
      "The final nonblank agent answer is identical whether delivered as items or a completion snapshot, including completion before acknowledgement.",
    authority: "Private structured turn output contract",
    limits: "Up to twelve items, unrelated thread output and both acknowledgement orders.",
  },
  histories: {
    arbitrary: fc.record({ entries: fc.array(entry, { maxLength: 12 }), completionFirst: fc.boolean() }),
    runs: 100,
    fixedSeeds: [318],
    fixed: [
      {
        name: "plan and blank after final answer",
        history: {
          entries: [
            { kind: "agent", text: " answer " },
            { kind: "plan", text: "plan" },
            { kind: "agent", text: "  " },
          ],
          completionFirst: true,
        },
      },
    ],
  },
  model: expectedAnswer,
  async driver({ entries, completionFirst }, observe) {
    const items = entries.map(({ kind, text }, i) =>
      kind === "agent" ? agentMessage(String(i), text) : { type: "plan" as const, id: String(i), text },
    );
    for (const streamed of [true, false]) {
      const fake = structuredTurnServer();
      const reply = deferred<TurnStartResponse>();
      fake.rpc["turn/start"].mockReturnValue(reply.promise);
      const running = fake.run();
      await fake.structuredTurnStarted;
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

      observe(streamed ? "streamed" : "snapshot", await running);
    }
  },
  check: (_, trace, expected) => differs("answer", "answer", trace, expected) ?? pass,
  calibrations: [
    {
      name: "blank or plan replaces the answer",
      law: "answer",
      history: { fixed: "plan and blank after final answer" },
      corrupt: (t) => [{ checkpoint: "streamed", value: "plan" }, ...t.slice(1)],
    },
  ],
});
