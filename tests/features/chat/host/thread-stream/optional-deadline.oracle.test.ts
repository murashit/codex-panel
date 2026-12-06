import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { inputRequest } from "../../support/optional-input";
import { pendingRequestFixture } from "../../support/pending-requests";
import { expectedDeadline, type Step } from "./optional-deadline.model";

const step = fc.tuple(fc.constantFrom("edit", "replay"), fc.integer({ min: 0, max: 1000 }));
oracleProperty({
  id: "requests.optional-deadline",
  owns: ["src/features/chat/host/thread-stream/pending-request-actions.ts"],
  law: {
    statement:
      "Only edits extend the displayed deadline. Timeout replies once through the latest responder and discards the expired draft.",
    authority: "Optional user-input deadline contract",
    limits: "One request, up to twelve edits and replays.",
  },
  histories: {
    arbitrary: fc.array(step, { minLength: 1, maxLength: 12 }),
    runs: 50,
    fixedSeeds: [20261206],
    fixed: [
      {
        name: "replay after edit",
        history: [
          ["edit", 500],
          ["replay", 100],
        ] as Step[],
      },
    ],
  },
  model: expectedDeadline,
  driver(steps, observe) {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    vi.setSystemTime(0);
    try {
      const { receive, pendingRequests, sessionActor } = pendingRequestFixture();
      const request = inputRequest(false);
      const responders = [receive(request)];
      const replies = () => responders.map((responder) => [...responder.respond.mock.calls]);
      const pending = () => sessionActor.getSnapshot().context.requests.pendingUserInputs;
      for (const [action, elapsed] of steps) {
        vi.advanceTimersByTime(elapsed);
        if (action === "replay") responders.push(receive(request));
        else pendingRequests.actions.setUserInputDraft(7, "direction", "Right");
        observe("deadline", pending()[0]?.autoResolutionAtMs ?? null);
      }
      const deadline = pending()[0]?.autoResolutionAtMs;
      if (typeof deadline !== "number") return;
      vi.advanceTimersByTime(deadline - Date.now() - 1);
      observe("before timeout", replies());
      vi.advanceTimersByTime(1);
      observe("expired", [replies(), pending().length]);
      pendingRequests.actions.setUserInputDraft(7, "direction", "late");
      receive(request);
      observe("late draft", pending()[0]?.params.questions[0]?.draft ?? null);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
  check: (_, trace, expected) => differs("request", "deadline", trace, expected) ?? pass,
  calibrations: [
    {
      name: "expired replay also answers the retired responder",
      law: "deadline",
      history: { fixed: "replay after edit" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "expired" ? { ...entry, value: [[[[{ answers: {} }]], [[{ answers: {} }]]], 0] } : entry,
        ),
    },
    {
      name: "replay extends deadline",
      law: "deadline",
      history: { fixed: "replay after edit" },
      corrupt: (t) => t.map((v, i) => (i === 1 ? { checkpoint: v.checkpoint, value: 120600 } : v)),
    },
  ],
});
