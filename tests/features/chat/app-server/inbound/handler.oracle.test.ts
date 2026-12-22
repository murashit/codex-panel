/**
 * Child approvals keep their original response channel and parent turn. A failed delivery remains
 * retryable.
 *
 * ```ts
 * requests.resolveApproval(81, action) // → request 82 stays pending
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { threadStreamRollbackCandidate } from "../../../../../src/features/chat/application/state/thread-stream";
import { localUserDialogueItemFromInput } from "../../../../../src/features/chat/application/submission/local-user-dialogue";
import { captureForkDisplaySnapshot } from "../../../../../src/features/chat/application/threads/fork-display-snapshot";
import { appServerAgentMessageFixture, appServerTurnFixture, appServerUserMessageFixture } from "../../../../support/app-server-records";
import { commandApprovalRequestFixture } from "../../../../support/server-requests";
import { activeRunningState } from "../../support/state";
import { sessionStreamItems } from "../../support/thread-stream";
import { commandApprovalAction, trackDirectSubagent } from "./handler.fixture";
import { definition } from "./handler.model";
import { handlerForState } from "./handler-fixture";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/app-server/inbound/handler.ts",
    "src/features/chat/app-server/inbound/server-requests.ts#ChatServerRequests.resolved",
  ],
  driver(phase, observe) {
    const respondToServerRequest = vi.fn();
    const rejectServerRequest = vi.fn();
    const handler = handlerForState(activeRunningState(), { respondToServerRequest, rejectServerRequest });
    const { sessionActor } = handler;
    trackDirectSubagent(handler, "child", "child-turn");
    const childRequest = commandApprovalRequestFixture(81, {
      threadId: "child",
      turnId: "child-turn",
      kind: phase === "resolved by server" ? "command" : "humanCommand",
      availableDecisions: ["accept"],
    });
    handler.handleServerRequest(childRequest);
    const action = commandApprovalAction(handler, 81, "accept");
    if (phase === "approval delivery fails" || phase === "approval scope closes") {
      const delivered: unknown[] = [];
      respondToServerRequest.mockImplementation((id: number, response: unknown) => delivered.push([id, response]));
      if (phase === "approval scope closes") handler.clearServerRequests("close");
      else
        respondToServerRequest.mockImplementationOnce(() => {
          throw new Error("Unavailable");
        });
      handler.pendingRequests.resolveApproval(81, action);
      const rows = sessionStreamItems(sessionActor.getSnapshot());
      observe("answer not delivered", {
        delivered: [...delivered],
        rejected: rejectServerRequest.mock.calls.length,
        markedAnswered: rows.some((row) => row.kind === "approvalResult"),
        ...(phase === "approval delivery fails"
          ? {
              failureReported: rows.some(
                (row) => row.kind === "system" && /could not send|not connected|disconnect|unavailable/iu.test(row.text),
              ),
            }
          : {}),
      });
      if (phase === "approval scope closes") handler.handleServerRequest(childRequest);
      const retry = commandApprovalAction(handler, 81, "accept");
      handler.pendingRequests.resolveApproval(81, retry);
      handler.pendingRequests.resolveApproval(81, retry);
      observe("child answer after retry", {
        delivered,
        pending: sessionActor.getSnapshot().context.requests.approvals.length,
        visibleTurns: sessionStreamItems(sessionActor.getSnapshot()).flatMap((row) => (row.kind === "approvalResult" ? [row.turnId] : [])),
      });
      return;
    }
    if (phase === "resolve child while parent waits" || phase === "resolve parent while child waits") {
      handler.handleServerRequest(
        commandApprovalRequestFixture(82, {
          threadId: "thread-active",
          turnId: "turn-active",
          kind: "command",
          availableDecisions: ["accept"],
        }),
      );
      const parentAction = commandApprovalAction(handler, 82, "accept");
      const childFirst = phase === "resolve child while parent waits";
      const snapshot = () => ({
        waiting: sessionActor.getSnapshot().context.requests.approvals.map((approval) => approval.requestId),
        replies: [...respondToServerRequest.mock.calls, ...rejectServerRequest.mock.calls],
      });
      handler.handleNotification({
        method: "serverRequest/resolved",
        params: { threadId: childFirst ? "child" : "thread-active", requestId: childFirst ? 81 : 82 },
      });
      handler.pendingRequests.resolveApproval(childFirst ? 81 : 82, childFirst ? action : parentAction);
      observe("other request still actionable", snapshot());
      handler.pendingRequests.resolveApproval(childFirst ? 82 : 81, childFirst ? parentAction : action);
      observe("answer the remaining request", snapshot());
      return;
    }
    if (phase === "resolved by server") {
      handler.handleNotification({ method: "serverRequest/resolved", params: { threadId: "child", requestId: 81 } });
      handler.pendingRequests.resolveApproval(81, action);
      handler.clearServerRequests("disconnect");
      const state = sessionActor.getSnapshot();
      observe("server resolved the request", {
        pending: state.context.requests.approvals.length,
        replies: respondToServerRequest.mock.calls.length + rejectServerRequest.mock.calls.length,
        visibleResults: sessionStreamItems(state).filter((row) => row.kind === "approvalResult").length,
      });
      return;
    }
    const completeParent = (turnId: string) =>
      handler.handleNotification({
        method: "turn/completed",
        params: {
          threadId: "thread-active",
          turn: appServerTurnFixture({
            id: turnId,
            status: "completed",
            itemsView: "full",
            items: [appServerUserMessageFixture(`${turnId}-prompt`, "Continue"), appServerAgentMessageFixture(`${turnId}-answer`, "Done")],
          }),
        },
      });
    completeParent("turn-active");
    handler.handleNotification({
      method: "turn/started",
      params: {
        threadId: "thread-active",
        turn: appServerTurnFixture({ id: "next-turn", status: "inProgress", itemsView: "full", items: [] }),
      },
    });
    if (phase === "starting") {
      completeParent("next-turn");
      sessionActor.send({
        type: "turn.optimistic-started",
        target: { threadId: "thread-active", revision: sessionActor.getSnapshot().context.panelTargetRevision },
        item: localUserDialogueItemFromInput({
          id: "pending-prompt",
          text: "Continue again",
          codexInput: [],
        }),
      });
    }
    handler.pendingRequests.resolveApproval(81, action);
    handler.pendingRequests.resolveApproval(81, action);
    const waiting = sessionStreamItems(sessionActor.getSnapshot());

    observe(
      "visible result turns",
      waiting.filter((row) => row.kind === "approvalResult").map((row) => row.turnId),
    );
    observe(
      "waiting",
      waiting.slice(0, 3).map((row) => (row.kind === "approvalResult" ? row.kind : row.id)),
    );
    if (phase === "starting") {
      sessionActor.send({
        type: "turn.start-failed",
        target: { threadId: "thread-active", revision: sessionActor.getSnapshot().context.panelTargetRevision },
        anchorItemId: "pending-prompt",
      });
    } else {
      completeParent("next-turn");
    }
    const state = sessionActor.getSnapshot();
    const stream = state.context.threadStream;
    const results = sessionStreamItems(state).filter((item) => item.kind === "approvalResult");

    const candidate = threadStreamRollbackCandidate(stream);
    observe("settled", [
      respondToServerRequest.mock.calls,
      state.context.requests.approvals.length,
      results.map((row) => [row.turnId, row.approval.status, row.approval.scope]),
      candidate?.turnId,
      candidate?.itemId,
      captureForkDisplaySnapshot(stream, { kind: "through-turn", turnId: "turn-active" }).history.items.filter(
        (row) => row.kind === "approvalResult",
      ).length,
      captureForkDisplaySnapshot(stream, { kind: "before-turn", turnId: "turn-active" }).history.items.filter(
        (row) => row.kind === "approvalResult",
      ).length,
    ]);
  },
});
