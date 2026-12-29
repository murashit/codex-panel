import { pendingApprovals } from "../../support/state";
import type { ServerNotification } from "../../../../../src/app-server/connection/rpc-messages";
import { appServerThreadFixture, appServerTurnFixture } from "../../../../support/app-server-records";
import { expectPresent } from "../../../../support/expect-present";
import type { TestChatInboundHandler } from "./handler-fixture";

type ThreadStartedNotification = Extract<ServerNotification, { method: "thread/started" }>;

export function commandApprovalAction(handler: TestChatInboundHandler, requestId: number, intent: "accept" | "decline") {
  const approval = expectPresent(pendingApprovals(handler.currentState()).find((item) => item.requestId === requestId));
  return expectPresent(approval.actionOptions?.find((option) => typeof option.action === "object" && option.action.intent === intent))
    .action;
}

export function trackDirectSubagent(handler: TestChatInboundHandler, threadId: string, turnId: string): void {
  handler.handleNotification({
    method: "thread/started",
    params: { thread: directSubagentThread(threadId, "thread-active") },
  } satisfies Extract<ServerNotification, { method: "thread/started" }>);
  handler.handleNotification({
    method: "turn/started",
    params: {
      threadId,
      turn: appServerTurnFixture({
        id: turnId,
        status: "inProgress",
        startedAt: 1,
        itemsView: "full",
        items: [],
      }),
    },
  } satisfies Extract<ServerNotification, { method: "turn/started" }>);
}

export function appServerThread(id: string, cwd: string): ThreadStartedNotification["params"]["thread"] {
  return appServerThreadFixture({
    id,
    sessionId: id,
    preview: "",
    ephemeral: false,
    historyMode: "paginated",
    modelProvider: "openai",
    createdAt: 0,
    updatedAt: 0,
    status: { type: "active", activeFlags: [] },
    cwd,
    cliVersion: "codex",
    source: "unknown",
    turns: [],
  });
}

export function directSubagentThread(id: string, parentThreadId: string): ThreadStartedNotification["params"]["thread"] {
  return {
    ...appServerThread(id, "/workspace/active"),
    parentThreadId,
    source: {
      subAgent: {
        thread_spawn: {
          parent_thread_id: parentThreadId,
          depth: 1,
          agent_path: null,
          agent_nickname: "Scout",
          agent_role: "explorer",
        },
      },
    },
    agentNickname: "Scout",
    agentRole: "explorer",
  };
}
