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
  owns: ["src/features/chat/app-server/inbound/handler.ts"],
  driver(phase, observe) {
    const respondToServerRequest = vi.fn();
    const handler = handlerForState(activeRunningState(), { respondToServerRequest });
    const { sessionActor } = handler;
    trackDirectSubagent(handler, "child", "child-turn");
    handler.handleServerRequest(
      commandApprovalRequestFixture(81, {
        threadId: "child",
        turnId: "child-turn",
        kind: "humanCommand",
        availableDecisions: ["accept"],
      }),
    );
    const action = commandApprovalAction(handler, 81, "accept");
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
    const result = sessionStreamItems(state).find((item) => item.kind === "approvalResult");

    const candidate = threadStreamRollbackCandidate(stream);
    observe("settled", [
      respondToServerRequest.mock.calls,
      state.context.requests.approvals.length,
      result?.turnId,
      result?.approval.status,
      result?.approval.scope,
      candidate?.turnId,
      candidate?.itemId,
      result !== undefined &&
        captureForkDisplaySnapshot(stream, { kind: "through-turn", turnId: "turn-active" }).history.items.includes(result),
      result !== undefined &&
        captureForkDisplaySnapshot(stream, { kind: "before-turn", turnId: "turn-active" }).history.items.includes(result),
    ]);
  },
});
