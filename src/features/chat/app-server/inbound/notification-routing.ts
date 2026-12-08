import type { ServerNotification } from "../../../../app-server/connection/rpc-messages";
import {
  type ActiveRouteScope,
  type AppServerRouteScope,
  isAppServerRouteScopeInActiveRouteScope,
  isTurnScopedAppServerRouteForIdlePanelTurn,
} from "./route-scope";

type ServerNotificationMethod = ServerNotification["method"];
type RoutedNotification<M extends ServerNotificationMethod> = Extract<ServerNotification, { method: M }>;
type NotificationRouteKind =
  | "streamUpdate"
  | "turnLifecycle"
  | "threadLifecycle"
  | "requestResolved"
  | "diagnosticStatus"
  | "userVisibleNotice";
type NotificationDescriptor<M extends ServerNotificationMethod> = {
  readonly kind: NotificationRouteKind;
  readonly scope: "threadCatalog" | ((notification: RoutedNotification<M>) => AppServerRouteScope);
};
type NotificationRegistry = Partial<{
  [Method in ServerNotificationMethod]: NotificationDescriptor<Method>;
}>;

export type ServerNotificationRoute =
  | { kind: "streamUpdate"; notification: StreamUpdateNotification }
  | { kind: "turnLifecycle"; notification: TurnLifecycleNotification }
  | { kind: "threadLifecycle"; notification: ThreadLifecycleNotification }
  | { kind: "requestResolved"; notification: RequestResolvedNotification }
  | { kind: "diagnosticStatus"; notification: DiagnosticStatusNotification }
  | { kind: "userVisibleNotice"; notification: UserVisibleNoticeNotification }
  | { kind: "ignored" }
  | { kind: "inactive"; notification: ServerNotification; scope: AppServerRouteScope };

const SERVER_NOTIFICATION_REGISTRY = {
  "thread/started": { kind: "threadLifecycle", scope: "threadCatalog" },
  "thread/settings/updated": { kind: "threadLifecycle", scope: threadOnlyNotificationScope },

  "item/agentMessage/delta": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "item/plan/delta": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "turn/plan/updated": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "item/reasoning/summaryTextDelta": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "item/reasoning/textDelta": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "item/reasoning/summaryPartAdded": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "item/started": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "item/completed": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "item/commandExecution/outputDelta": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "item/fileChange/patchUpdated": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "hook/started": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "hook/completed": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "item/mcpToolCall/progress": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "item/autoApprovalReview/started": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "item/autoApprovalReview/completed": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "modelProvider/authRecoveryStarted": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  "modelProvider/authRecoveryCompleted": { kind: "streamUpdate", scope: threadTurnNotificationScope },
  guardianWarning: { kind: "streamUpdate", scope: threadOnlyNotificationScope },

  "turn/started": { kind: "turnLifecycle", scope: turnNotificationScope },
  "turn/completed": { kind: "turnLifecycle", scope: turnNotificationScope },

  "serverRequest/resolved": { kind: "requestResolved", scope: threadOnlyNotificationScope },

  "thread/tokenUsage/updated": { kind: "diagnosticStatus", scope: threadTurnNotificationScope },

  "model/rerouted": { kind: "userVisibleNotice", scope: threadTurnNotificationScope },
  deprecationNotice: { kind: "userVisibleNotice", scope: unscopedNotificationScope },
  error: { kind: "userVisibleNotice", scope: threadTurnNotificationScope },
  warning: { kind: "userVisibleNotice", scope: threadOnlyNotificationScope },
  configWarning: { kind: "userVisibleNotice", scope: unscopedNotificationScope },
  "windows/worldWritableWarning": { kind: "userVisibleNotice", scope: unscopedNotificationScope },
  "windowsSandbox/setupCompleted": { kind: "userVisibleNotice", scope: unscopedNotificationScope },
} satisfies NotificationRegistry;

type RegisteredNotificationMethod = keyof typeof SERVER_NOTIFICATION_REGISTRY & ServerNotificationMethod;
type MethodsForKind<Kind extends NotificationRouteKind> = {
  [Method in RegisteredNotificationMethod]: (typeof SERVER_NOTIFICATION_REGISTRY)[Method] extends { readonly kind: Kind } ? Method : never;
}[RegisteredNotificationMethod];
type NotificationForKind<Kind extends NotificationRouteKind> = RoutedNotification<Extract<MethodsForKind<Kind>, ServerNotificationMethod>>;
export type StreamUpdateNotification = NotificationForKind<"streamUpdate">;
export type TurnLifecycleNotification = NotificationForKind<"turnLifecycle">;
export type ThreadLifecycleNotification = NotificationForKind<"threadLifecycle">;
type RequestResolvedNotification = NotificationForKind<"requestResolved">;
type DiagnosticStatusNotification = NotificationForKind<"diagnosticStatus">;
export type UserVisibleNoticeNotification = NotificationForKind<"userVisibleNotice">;

export function isStreamOrTurnLifecycleNotification(
  notification: ServerNotification,
): notification is StreamUpdateNotification | TurnLifecycleNotification {
  if (!isRegisteredNotificationMethod(notification.method)) return false;
  const kind = SERVER_NOTIFICATION_REGISTRY[notification.method].kind;
  return kind === "streamUpdate" || kind === "turnLifecycle";
}

export function routeServerNotification(notification: ServerNotification, scope: ActiveRouteScope): ServerNotificationRoute {
  if (!isRegisteredNotificationMethod(notification.method)) return { kind: "ignored" };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- The method used for lookup selects exactly the scope function that accepts this notification.
  const descriptor = SERVER_NOTIFICATION_REGISTRY[notification.method] as NotificationDescriptor<ServerNotificationMethod>;
  if (descriptor.scope !== "threadCatalog") {
    const routeScope = descriptor.scope(notification);
    if (
      !isAppServerRouteScopeInActiveRouteScope(routeScope, scope) ||
      (descriptor.kind === "streamUpdate" && isTurnScopedAppServerRouteForIdlePanelTurn(routeScope, scope))
    )
      return { kind: "inactive", notification, scope: routeScope };
  }

  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- The registry pairs each method with its route kind; indexed lookup does not preserve that relationship.
  return { kind: descriptor.kind, notification } as ServerNotificationRoute;
}

function isRegisteredNotificationMethod(method: ServerNotificationMethod): method is RegisteredNotificationMethod {
  return Object.hasOwn(SERVER_NOTIFICATION_REGISTRY, method);
}

function turnNotificationScope(notification: { params: { threadId: string; turn: { id: string } } }): AppServerRouteScope {
  return { threadId: notification.params.threadId, turnId: notification.params.turn.id };
}

function threadTurnNotificationScope(notification: { params: { threadId: string | null; turnId: string | null } }): AppServerRouteScope {
  return { threadId: notification.params.threadId, turnId: notification.params.turnId };
}

function threadOnlyNotificationScope(notification: { params: { threadId: string | null } }): AppServerRouteScope {
  return { threadId: notification.params.threadId, turnId: null };
}

function unscopedNotificationScope(): AppServerRouteScope {
  return { threadId: null, turnId: null };
}
