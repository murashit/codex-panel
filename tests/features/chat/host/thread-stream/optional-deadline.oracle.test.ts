import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { inputRequest } from "../../support/optional-input";
import { pendingRequestFixture } from "../../support/pending-requests";
import { definition } from "./optional-deadline.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/application/state/session-machine.ts", "src/features/chat/host/thread-stream/pending-request-actions.ts"],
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
});
