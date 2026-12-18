import type { ServerNotification } from "../../../../app-server/connection/rpc-messages";
import { threadFromAppServerRecord } from "../../../../app-server/services/threads";
import { normalizeReasoningEffort } from "../../../../domain/runtime/catalog";
import { parseServiceTier } from "../../../../domain/runtime/settings";
import type { ThreadTokenUsage, TokenUsageBreakdown } from "../../../../domain/runtime/usage";
import type { ThreadTokenUsage as AppServerThreadTokenUsage } from "../../../../generated/app-server/v2/ThreadTokenUsage";
import type { ChatSessionEvent } from "../../application/state/events";
import { activeThreadId, activeThreadState, type ChatSessionSnapshot } from "../../application/state/model";
import type { SubagentActivityAction } from "../../application/state/subagent-activity";
import { projectTurnRuntimeFact } from "../../application/turns/runtime-fact-projection";
import type { TurnRuntimeFact } from "../../application/turns/runtime-facts";
import { isStreamOrTurnLifecycleNotification, routeServerNotification, type ThreadLifecycleNotification } from "./notification-routing";
import { type RuntimeFactSource, turnRuntimeFactFromNotification } from "./runtime-fact-adapter";

type ChatInboundEffect = {
  type: "maybe-name-thread";
  threadId: string;
  turnId: string;
};

export interface ChatInboundPlan {
  actions: readonly ChatSessionEvent[];
  effects: readonly ChatInboundEffect[];
}

export type LocalItemIdProvider = (prefix: string) => string;

const EMPTY_PLAN: ChatInboundPlan = { actions: [], effects: [] };

export function planChatInboundNotification(
  state: ChatSessionSnapshot,
  notification: ServerNotification,
  localItemId: LocalItemIdProvider,
): ChatInboundPlan {
  const route = routeServerNotification(notification, {
    activeThreadId: activeThreadId(state),
    activeTurnId: state.context.activeTurn.turnId,
  });
  switch (route.kind) {
    case "inactive":
      return planTrackedSubagentNotification(state, route.scope.threadId, route.notification, localItemId);
    case "ignored":
      return EMPTY_PLAN;
    case "streamUpdate":
    case "turnLifecycle":
    case "requestResolved":
    case "userVisibleNotice":
      return planTurnRuntimeNotification(state, route.notification, localItemId);
    case "threadLifecycle":
      return planThreadLifecycle(state, route.notification);
    case "diagnosticStatus":
      return actionPlan({
        type: "active-thread.token-usage-set",
        tokenUsage: threadTokenUsageFromRuntimeUsage(route.notification.params.tokenUsage),
      });
  }
}

function planTurnRuntimeNotification(
  state: ChatSessionSnapshot,
  notification: RuntimeFactSource,
  localItemId: LocalItemIdProvider,
): ChatInboundPlan {
  const fact = turnRuntimeFactFromNotification(notification, localItemId);
  if (!fact) return EMPTY_PLAN;
  const { events, completion } = projectTurnRuntimeFact(state, fact);
  return {
    actions: [...events, ...subagentTrackingActionsFromParentFact(state, fact)],
    effects:
      completion?.outcome === "completed" &&
      !state.context.threadStream.hasPriorTurns &&
      activeThreadState(state)?.lifetime.kind !== "ephemeral"
        ? [
            {
              type: "maybe-name-thread",
              threadId: completion.threadId,
              turnId: completion.turnId,
            },
          ]
        : [],
  };
}

function planTrackedSubagentNotification(
  state: ChatSessionSnapshot,
  threadId: string | null,
  notification: ServerNotification,
  localItemId: LocalItemIdProvider,
): ChatInboundPlan {
  if (!threadId || !state.context.activeTurn.subagents.byThreadId.has(threadId)) return EMPTY_PLAN;
  if (!isStreamOrTurnLifecycleNotification(notification)) return EMPTY_PLAN;
  const fact = turnRuntimeFactFromNotification(notification, localItemId);
  return fact ? { actions: [{ type: "subagent-activity.runtime-fact", threadId, fact }], effects: [] } : EMPTY_PLAN;
}

function subagentTrackingActionsFromParentFact(state: ChatSessionSnapshot, fact: TurnRuntimeFact): SubagentActivityAction[] {
  const parentTurnId = state.context.activeTurn.turnId;
  if (!parentTurnId) return [];
  if (
    fact.type !== "itemStarted" &&
    fact.type !== "itemContentUpdated" &&
    fact.type !== "taskProgressUpdated" &&
    fact.type !== "itemCompleted"
  )
    return [];
  if (fact.item.kind !== "agent" || fact.item.turnId !== parentTurnId) return [];
  const item = fact.item;
  if (item.coordinationUpdate === "snapshot") {
    const threadIds = new Set([...item.targets.map((target) => target.threadId), ...item.agents.map((agent) => agent.threadId)]);
    return [...threadIds].map((threadId) => ({ type: "subagent-activity.tracked", threadId, parentTurnId }));
  }
  const coordinationUpdate = item.coordinationUpdate;
  return item.targets.map((target) => ({
    type: "subagent-activity.coordination-observed",
    threadId: target.threadId,
    parentTurnId,
    agentLabel: target.label ?? null,
    coordinationUpdate,
  }));
}

function planThreadLifecycle(state: ChatSessionSnapshot, notification: ThreadLifecycleNotification): ChatInboundPlan {
  switch (notification.method) {
    case "thread/started":
      return threadStartedPlan(state, notification);
    case "thread/settings/updated": {
      if (activeThreadId(state) !== notification.params.threadId) return EMPTY_PLAN;
      const settings = notification.params.threadSettings;
      return actionPlan({
        type: "active-thread.settings-applied",
        model: settings.model,
        modelProvider: settings.modelProvider,
        reasoningEffort: normalizeReasoningEffort(settings.effort),
        collaborationMode: settings.collaborationMode.mode,
        serviceTier: parseServiceTier(settings.serviceTier),
        approvalsReviewer: settings.approvalsReviewer,
        approvalPolicyKnown: true,
        sandboxPolicyKnown: true,
        permissionProfileKnown: true,
        approvalPolicy: settings.approvalPolicy,
        sandboxPolicy: settings.sandboxPolicy,
        activePermissionProfile: settings.activePermissionProfile,
      });
    }
  }
}

function threadStartedPlan(
  state: ChatSessionSnapshot,
  notification: Extract<ThreadLifecycleNotification, { method: "thread/started" }>,
): ChatInboundPlan {
  const thread = threadFromAppServerRecord(notification.params.thread);
  const activeParentTurnId = state.context.activeTurn.turnId;
  const trackAction: SubagentActivityAction[] =
    thread.provenance.kind === "subagent" && thread.provenance.parentThreadId === activeThreadId(state) && activeParentTurnId
      ? [{ type: "subagent-activity.tracked", threadId: thread.id, parentTurnId: activeParentTurnId }]
      : [];
  return { actions: trackAction, effects: [] };
}

function actionPlan(action: ChatSessionEvent): ChatInboundPlan {
  return { actions: [action], effects: [] };
}

function threadTokenUsageFromRuntimeUsage(usage: AppServerThreadTokenUsage): ThreadTokenUsage {
  return {
    total: tokenUsageBreakdownFromRuntimeBreakdown(usage.total),
    last: tokenUsageBreakdownFromRuntimeBreakdown(usage.last),
    modelContextWindow: usage.modelContextWindow,
  };
}

function tokenUsageBreakdownFromRuntimeBreakdown(breakdown: AppServerThreadTokenUsage["total"]): TokenUsageBreakdown {
  return {
    totalTokens: breakdown.totalTokens,
    inputTokens: breakdown.inputTokens,
    cachedInputTokens: breakdown.cachedInputTokens,
    outputTokens: breakdown.outputTokens,
    reasoningOutputTokens: breakdown.reasoningOutputTokens,
  };
}
