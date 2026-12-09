import { describe, expect, it, vi } from "vitest";
import type { ServerNotification, ServerRequest } from "../../../../../src/app-server/connection/rpc-messages";
import { appServerAgentMessageFixture, appServerTurnFixture, appServerUserMessageFixture } from "../../../../support/app-server-records";
import {
  commandApprovalRequestFixture,
  mcpFormRequestFixture,
  permissionsApprovalRequestFixture,
  userInputRequestFixture,
} from "../../../../support/server-requests";
import { sessionFixture, transitionSession } from "../../support/state";
import { sessionStreamItems } from "../../support/thread-stream";
import { handlerForState } from "./handler-fixture";

const scope = { threadId: "thread-active", turnId: "turn-active" };
const running = () => sessionFixture({ activeThread: { id: scope.threadId }, activeTurn: { turnId: scope.turnId } });

describe("chat inbound routing", () => {
  it.each([
    { panel: "empty", state: sessionFixture() },
    { panel: "idle", state: sessionFixture({ activeThread: { id: scope.threadId } }) },
    { panel: "another thread", state: sessionFixture({ activeThread: { id: "thread-other" }, activeTurn: { turnId: scope.turnId } }) },
    { panel: "another turn", state: sessionFixture({ activeThread: { id: scope.threadId }, activeTurn: { turnId: "turn-other" } }) },
  ])("keeps private turn content out of a panel that is $panel", ({ state }) => {
    const maybeNameThread = vi.fn();
    const handler = handlerForState(state, { maybeNameThread });
    handler.handleNotification({
      method: "item/agentMessage/delta",
      params: { ...scope, itemId: "answer", delta: "Private answer" },
    });
    handler.handleNotification({
      method: "turn/plan/updated",
      params: { ...scope, explanation: "Private plan", plan: [{ step: "Private step", status: "inProgress" }] },
    });
    handler.handleNotification({
      method: "modelProvider/authRecoveryStarted",
      params: { ...scope, provider: "aws", message: "Refreshing credentials." },
    });
    expect(handler.currentState().context.activeTurn.authRecovery).toBeNull();
    handler.handleNotification(turnCompletedNotification());
    expect(sessionStreamItems(handler.currentState())).toEqual([]);
    expect(handler.currentState().context.activeTurn.turnId).toBe(state.context.activeTurn.turnId);
    expect(maybeNameThread).not.toHaveBeenCalled();
  });

  it("ignores an earlier turn’s delayed start and model switch while a later turn is active", () => {
    const handler = handlerForState(running());
    handler.handleNotification({
      method: "turn/started",
      params: {
        threadId: scope.threadId,
        turn: appServerTurnFixture({ id: "turn-previous", status: "inProgress", itemsView: "full", items: [] }),
      },
    });
    handler.handleNotification({
      method: "model/rerouted",
      params: {
        threadId: scope.threadId,
        turnId: "turn-previous",
        fromModel: "original-model",
        toModel: "replacement-model",
        reason: "highRiskCyberActivity",
      },
    });
    expect(handler.currentState().context.activeTurn.turnId).toBe(scope.turnId);
    expect(sessionStreamItems(handler.currentState())).toEqual([]);
  });

  it.each([
    ["modelProvider/authRecoveryStarted", " Refreshing credentials. ", { message: "Refreshing credentials.", phase: "running" }],
    ["modelProvider/authRecoveryCompleted", " Credentials ready. ", { message: "Credentials ready.", phase: "completed" }],
    ["modelProvider/authRecoveryCompleted", " ", { message: "Credentials refreshed.", phase: "completed" }],
  ] as const)("shows %s progress on the active turn", (method, message, progress) => {
    const handler = handlerForState(running());
    handler.handleNotification({ method, params: { ...scope, provider: "", message } });
    expect(handler.currentState().context.activeTurn.authRecovery).toEqual(progress);
  });

  it.each([
    { kind: "ephemeral", mode: "ordinary" },
    { kind: "ephemeral", mode: "side-chat", sourceThreadId: "parent", sourceThreadTitle: null },
  ] as const)("completes a $mode conversation without scheduling automatic naming", (lifetime) => {
    const maybeNameThread = vi.fn();
    const handler = handlerForState(
      sessionFixture({ activeThread: { id: scope.threadId, lifetime }, activeTurn: { turnId: scope.turnId } }),
      { maybeNameThread },
    );
    handler.handleNotification(turnCompletedNotification());
    expect(handler.currentState().context.activeTurn.turnId).toBeNull();
    expect(sessionStreamItems(handler.currentState())).toMatchObject([{ text: "hello" }, { text: "done" }]);
    expect(maybeNameThread).not.toHaveBeenCalled();
  });

  it.each([
    commandApprovalRequestFixture(1, scope),
    fileChangeApprovalRequest(),
    permissionsApprovalRequestFixture(3, scope),
    userInputRequestFixture(4, { isBlocking: true }),
    mcpFormRequestFixture(5, { type: "object", properties: {} }),
    dynamicToolCallRequest(),
    { id: 7, method: "future/request", params: scope } as unknown as ServerRequest,
  ])("leaves $method available to its owning panel", (request) => {
    for (const state of [
      sessionFixture(),
      sessionFixture({ activeThread: { id: scope.threadId }, activeTurn: { turnId: "turn-other" } }),
      sessionFixture({ activeThread: { id: "thread-other" }, activeTurn: { turnId: scope.turnId } }),
    ]) {
      const respondToServerRequest = vi.fn();
      const rejectServerRequest = vi.fn();
      const handler = handlerForState(state, { respondToServerRequest, rejectServerRequest });
      expect(handler.handleServerRequest(request)).toBe(false);
      expect(handler.currentState().context.requests).toEqual(state.context.requests);
      expect(respondToServerRequest).not.toHaveBeenCalled();
      expect(rejectServerRequest).not.toHaveBeenCalled();
    }
  });

  it.each([
    ...unscopedUnsupportedRequests(),
    {
      id: "verification-1",
      method: "mcpServer/elicitation/request",
      params: {
        threadId: "thread-active",
        turnId: "turn-active",
        serverName: "verification-server",
        environmentId: null,
        mode: "openai/userVerification",
        _meta: null,
        title: "Verify your identity",
        description: "Confirm access",
        challenge: "Y2hhbGxlbmdl",
      },
    } satisfies ServerRequest,
    {
      id: 11,
      method: "mcpServer/elicitation/request",
      params: {
        ...scope,
        serverName: "github",
        environmentId: null,
        mode: "openai/form",
        _meta: null,
        message: "Issue details",
        requestedSchema: { type: "object", required: ["nested"], properties: { nested: { type: "object" } } },
      },
    } satisfies ServerRequest,
  ])("rejects unsupported $method requests with a diagnostic and no prompt", (request) => {
    const rejectServerRequest = vi.fn();
    const state = running();
    const handler = handlerForState(state, { rejectServerRequest });
    expect(handler.handleServerRequest(request)).toBe(true);
    const message = `Rejected unsupported app-server request: ${request.method}`;
    expect(rejectServerRequest).toHaveBeenCalledExactlyOnceWith(request.id, -32601, message);
    expect(sessionStreamItems(handler.currentState())).toMatchObject([{ kind: "system", text: message }]);
    expect(handler.currentState().context.requests).toEqual(state.context.requests);
  });

  it.each([
    { method: "account/updated", params: { authMode: null, planType: null, reason: "workspaceRoutingReady" } } satisfies ServerNotification,
    {
      method: "thread/status/changed",
      params: { threadId: "thread-child", status: { type: "idle" } },
    } satisfies ServerNotification,
    {
      method: "future/notification",
      params: { threadId: "thread-active", turnId: "turn-active" },
    } as unknown as ServerNotification,
  ])("leaves chat state and follow-up effects unchanged for unused $method notifications", (notification) => {
    const state = transitionSession(running(), {
      type: "subagent-activity.tracked",
      threadId: "thread-child",
      parentTurnId: "turn-active",
    });
    const maybeNameThread = vi.fn();
    const handler = handlerForState(state, { maybeNameThread });
    const before = handler.currentState().context;
    handler.handleNotification(notification);
    expect(handler.currentState().context).toEqual(before);
    expect(maybeNameThread).not.toHaveBeenCalled();
  });
});

function fileChangeApprovalRequest(): ServerRequest {
  return {
    id: 8,
    method: "item/fileChange/requestApproval",
    params: {
      threadId: "thread-active",
      turnId: "turn-active",
      itemId: "file-change",
      startedAtMs: 1,
      reason: "Need write access",
      grantRoot: "/tmp/project",
    },
  };
}

function dynamicToolCallRequest(): ServerRequest {
  return {
    id: 10,
    method: "item/tool/call",
    params: {
      threadId: "thread-active",
      turnId: "turn-active",
      callId: "call",
      namespace: null,
      tool: "example",
      arguments: {},
    },
  };
}

function unscopedUnsupportedRequests(): ServerRequest[] {
  return [
    {
      id: 4,
      method: "account/chatgptAuthTokens/refresh",
      params: { reason: "unauthorized", previousAccountId: null },
    },
    {
      id: 5,
      method: "attestation/generate",
      params: {},
    },
    {
      id: 6,
      method: "applyPatchApproval",
      params: { conversationId: "thread-active", callId: "patch-1", fileChanges: {}, reason: "Patch requested", grantRoot: null },
    },
    {
      id: 7,
      method: "execCommandApproval",
      params: {
        conversationId: "thread-active",
        callId: "exec-1",
        approvalId: null,
        command: ["npm", "test"],
        cwd: "/tmp/project",
        reason: "Run tests",
        parsedCmd: [],
      },
    },
  ];
}

function turnCompletedNotification(): ServerNotification {
  return {
    method: "turn/completed",
    params: {
      threadId: "thread-active",
      turn: appServerTurnFixture({
        id: "turn-active",
        status: "completed",
        completedAt: 2,
        durationMs: 1,
        itemsView: "full",
        items: [appServerUserMessageFixture("u1", "hello"), appServerAgentMessageFixture("a1", "done")],
      }),
    },
  };
}
