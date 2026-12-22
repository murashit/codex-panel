/**
 * Only the resumed conversation's current turn may change its answer or end the turn.
 *
 * ```ts
 * actor.send(oldCompletion) // → the current response keeps streaming
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { threadStreamItems } from "../../../../../src/features/chat/application/state/thread-stream";
import { resumeSession } from "../../support/activation-event";
import { assistantDelta } from "../../support/thread-stream";
import { definition } from "./turn-scope.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/application/state/session-machine.ts"],
  driver(visits, observe) {
    const actor = createChatSessionActor();
    function record(checkpoint: string) {
      const s = actor.getSnapshot();
      observe(checkpoint, {
        thread: activeThreadId(s),
        running: s.hasTag("turn-busy"),
        turn: s.context.activeTurn.turnId,
        rows: threadStreamItems(s.context.threadStream).map((item) => ["text" in item ? item.text : null, item.turnId]),
      });
    }
    try {
      for (const [index, { thread, deliveries }] of visits.entries()) {
        if (index) actor.send({ type: "connection.scoped-cleared" });
        resumeSession(actor, thread, { initialHistoryPage: { turns: [], nextCursor: null, activeTurnId: `turn-${index}` } });
        record("resume");
        for (const [position, { age, kind }] of deliveries.entries()) {
          const turnId = `turn-${Math.max(0, index - age)}`;
          if (kind === "complete") actor.send({ type: "turn.completed", turnId, outcome: "completed", turnItems: [] });
          else actor.send(assistantDelta({ turnId, itemId: "answer", delta: String(position) }));
          record("delivery");
        }
      }
    } finally {
      actor.stop();
    }
  },
});
