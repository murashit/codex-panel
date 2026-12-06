import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { threadStreamItems } from "../../../../../src/features/chat/application/state/thread-stream";
import { resumedThreadFixture } from "../../support/activation-event";
import { assistantDelta } from "../../support/thread-stream";
import { expectedTurns } from "./turn-scope.model";

const visit = fc.record({
  thread: fc.constantFrom("a", "b"),
  deliveries: fc.array(
    fc.record({
      age: fc.nat(3),
      kind: fc.constantFrom("delta", "complete"),
    }),
    { maxLength: 10, size: "max" },
  ),
});

oracleProperty({
  id: "conversation.turn-isolation",
  owns: ["src/features/chat/application/state/session-machine.ts"],
  law: {
    statement: "Each resumed conversation accepts only its current turn's deltas and terminal event.",
    authority: "docs/design.md — conversation ownership and turn scope",
    limits: "Two thread IDs, at most eight resumes and ten deliveries per visit.",
  },
  histories: {
    arbitrary: fc.array(visit, { minLength: 2, maxLength: 8 }),
    runs: 100,
    fixedSeeds: [3257],
    fixed: [
      {
        name: "late completion after switching",
        history: [
          { thread: "a", deliveries: [] },
          {
            thread: "b",
            deliveries: [
              { age: 0, kind: "delta" },
              { age: 1, kind: "delta" },
              { age: 1, kind: "complete" },
              { age: 0, kind: "complete" },
            ],
          },
        ],
      },
    ],
  },
  model: expectedTurns,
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
        actor.send(resumedThreadFixture(thread, { activeTurnId: `turn-${index}` }));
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
  check: (_, trace, expected) => differs("active turn", "isolation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale completion closes the current turn",
      law: "isolation",
      history: { fixed: "late completion after switching" },
      corrupt: (t) => t.map((e, i) => (i === 4 ? { ...e, value: { ...(e.value as object), running: false, turn: null } } : e)),
    },
  ],
});
