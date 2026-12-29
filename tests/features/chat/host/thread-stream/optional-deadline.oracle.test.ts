// @vitest-environment jsdom
/**
 * An edit extends the optional question's deadline by two minutes. A replay replaces only the responder.
 *
 * ```ts
 * requests.setUserInputDraft(7, "direction", "Right") // → timeout sends an empty answer to the latest responder
 * ```
 */
import { pendingInputs } from "../../support/state";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { inputRequest } from "../../support/optional-input";
import { pendingRequestFixture } from "../../support/pending-requests";
import { renderPendingRequestNode, unmountUiRootInAct } from "../../ui/thread-stream/rendering/test-helpers";
import { definition } from "./optional-deadline.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/application/pending-requests/controller.ts#PendingRequests.queueUserInput",
    "src/features/chat/application/pending-requests/controller.ts#PendingRequests.setUserInputDraft",
    "src/features/chat/host/thread-stream/pending-request-actions.ts#setUserInputDraft",
    "src/features/chat/application/state/session-machine.ts",
    "src/features/chat/ui/thread-stream/pending-request-block.dom.tsx#useUserInputBody",
  ],
  driver(steps, observe) {
    vi.useFakeTimers();
    const card = document.createElement("div");
    vi.setSystemTime(0);
    const { receive, pendingRequests, sessionActor } = pendingRequestFixture();
    try {
      const request = inputRequest(false);
      const responders = [receive(request)];
      const replies = () => responders.map((responder) => [...responder.respond.mock.calls]);
      const pending = () => pendingInputs(sessionActor.getSnapshot());
      let idleSince = Date.now();
      for (const [action, elapsed] of steps) {
        vi.advanceTimersByTime(elapsed);
        if (action === "replay") responders.push(receive(request));
        else {
          pendingRequests.actions.setUserInputDraft(7, "direction", "Right");
          idleSince = Date.now();
        }
      }
      vi.advanceTimersByTime(idleSince + 120_000 - Date.now() - 5_000);
      renderPendingRequestNode(card, sessionActor.getSnapshot().context.requests, new Set(), pendingRequests.actions);
      const warning = card.querySelector(".codex-panel__pending-request-body")?.textContent ?? "";
      observe("expiry warning", /\b0?5 seconds\b/iu.test(warning));
      vi.advanceTimersByTime(4_999);
      observe("before timeout", replies());
      vi.advanceTimersByTime(1);
      observe("expired", [replies(), pending().length]);
      pendingRequests.actions.setUserInputDraft(7, "direction", "late");
      receive(request);
      observe("late draft", pending()[0]?.params.questions[0]?.draft ?? null);
    } finally {
      unmountUiRootInAct(card);
      sessionActor.stop();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  },
});
