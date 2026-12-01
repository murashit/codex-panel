import { Notice } from "obsidian";
import { StaleConnectionError } from "../../../../app-server/connection/connection-manager";
import type { AppServerContextConnection, AppServerContextConnectionLease } from "../../../../app-server/connection/context-connection";
import type { AppServerExecutionContext } from "../../../../domain/runtime/execution-context";
import { type ChatInboundHandler, createChatInboundHandler } from "../../app-server/inbound/handler";
import { type ChatConnectionCoordinator, createChatConnectionCoordinator } from "../../application/connection/connection-coordinator";
import { executePanelDynamicTool } from "../../application/dynamic-tools";
import type { LocalIdSource } from "../../application/local-id-source";
import type { ChatSessionActor } from "../../application/state/actor";
import { activeThreadId, type ChatConnectionPhase } from "../../application/state/model";
import { threadStreamItems } from "../../application/state/thread-stream";
import { panelThreadSubscriptions } from "../../application/threads/thread-subscriptions";
import { completedTurnTitleContext } from "../../application/threads/title-context";
import type { ChatPanelEnvironment } from "../contracts";
import { listLinkedNotes } from "../obsidian/note-links.obsidian";
import { resolveObsidianWikilinks } from "../obsidian/wikilink-resolution.obsidian";
import type { SessionThreadReadState } from "./thread-read-state";

export interface ChatSessionConnectionAccess {
  readonly appServerConnection: Pick<AppServerContextConnection, "createLease" | "withClient">;
  readonly appServerContext: Readonly<AppServerExecutionContext>;
}

interface SessionConnectionStatus {
  set: (statusText: string, phase?: ChatConnectionPhase) => void;
  addSystemMessage: (text: string) => void;
}

interface SessionConnectionInput {
  ensureModels: () => Promise<void>;
  connection: AppServerContextConnectionLease;
  localItemIds: LocalIdSource;
  status: SessionConnectionStatus;
  threadReadState: Pick<SessionThreadReadState, "receive">;
}

interface SessionConnectionHost {
  environment: {
    obsidian: Pick<ChatPanelEnvironment["obsidian"], "app">;
    plugin: {
      appServerContext: ChatSessionConnectionAccess["appServerContext"];
      appServerQueries: Pick<ChatPanelEnvironment["plugin"]["appServerQueries"], "ensureAppServerMetadata" | "refreshAppServerMetadata">;
      toolInventoryQueries: Pick<ChatPanelEnvironment["plugin"]["toolInventoryQueries"], "refresh">;
      threadCatalog: Pick<
        ChatPanelEnvironment["plugin"]["threadCatalog"],
        "fetchActiveThreads" | "refreshActiveThreads" | "activeThreadsSnapshot"
      >;
      threadAutoTitleWork: ChatPanelEnvironment["plugin"]["threadAutoTitleWork"];
    };
  };
  sessionActor: ChatSessionActor;
  canConnect: () => boolean;
  invalidateThreadWork: () => void;
  refreshTabHeader: () => void;
}

export interface SessionConnection {
  coordinator: ChatConnectionCoordinator;
  inboundHandler: ChatInboundHandler;
  invalidateConnectionScope: () => void;
  deactivate: () => void;
  refreshSharedThreads: () => Promise<void>;
}

export function createSessionConnection(host: SessionConnectionHost, input: SessionConnectionInput): SessionConnection {
  const { environment, sessionActor } = host;
  const { connection, localItemIds, status } = input;
  let active = true;
  const updateThreadSubscriptions = () => {
    connection.updateThreadSubscriptions(panelThreadSubscriptions(sessionActor.getSnapshot()));
  };
  const subscription = sessionActor.subscribe(updateThreadSubscriptions);
  updateThreadSubscriptions();
  const refreshSharedThreads = async (): Promise<void> => {
    await environment.plugin.threadCatalog.refreshActiveThreads();
  };
  const ensureSharedThreads = async (): Promise<void> => {
    await environment.plugin.threadCatalog.fetchActiveThreads();
  };
  const inboundHandler = createChatInboundHandler(
    sessionActor,
    {
      maybeNameThread: (threadId, turnId, completedTurnTranscriptSummary) => {
        if (environment.plugin.threadCatalog.activeThreadsSnapshot()?.some((thread) => thread.id === threadId && thread.name?.trim()))
          return;
        const state = sessionActor.getSnapshot();
        const items = activeThreadId(state) === threadId ? threadStreamItems(state.context.threadStream) : [];
        const context = completedTurnTitleContext(turnId, items, completedTurnTranscriptSummary);
        if (context) environment.plugin.threadAutoTitleWork.submit(threadId, context);
      },
      executeDynamicTool: (call) =>
        executePanelDynamicTool(call, {
          listNotes: (direction, args) => listLinkedNotes(environment.obsidian.app, direction, args),
          resolveWikilinks: (argumentsValue) => resolveObsidianWikilinks(environment.obsidian.app, argumentsValue),
        }),
    },
    localItemIds,
  );
  const invalidateConnectionScope = () => {
    inboundHandler.clearServerRequests();
  };
  const connectionCoordinator = createChatConnectionCoordinator({
    sessionActor,
    invalidateThreadWork: () => {
      host.invalidateThreadWork();
    },
    canConnect: host.canConnect,
    connection: {
      connect: () =>
        connection.connect({
          onNotification: (notification) => {
            if (!active) return;
            if (notification.method === "thread/readState/changed") input.threadReadState.receive(notification.params);
            inboundHandler.handleNotification(notification);
          },
          onServerRequest: (request, responder) => {
            if (!active) return false;
            return inboundHandler.handleServerRequest(request, responder);
          },
          onLog: (message) => {
            if (!active) return;
            inboundHandler.handleAppServerLog(message);
          },
          onExit: () => {
            if (!active) return;
            invalidateConnectionScope();
            connectionCoordinator.handleExit();
          },
        }),
      isConnected: () => connection.isConnected(),
    },
    ensureAppServerMetadata: async () => {
      await Promise.all([environment.plugin.appServerQueries.ensureAppServerMetadata(), input.ensureModels()]);
    },
    refreshAppServerMetadata: async () => {
      try {
        await environment.plugin.appServerQueries.refreshAppServerMetadata();
      } finally {
        await input.ensureModels();
      }
    },
    refreshToolInventory: () => environment.plugin.toolInventoryQueries.refresh(activeThreadId(sessionActor.getSnapshot())),
    ensureSharedThreads,
    refreshSharedThreads,
    refreshTabHeader: () => {
      host.refreshTabHeader();
    },
    setStatus: status.set,
    addSystemMessage: status.addSystemMessage,
    isStaleConnectionError: (error) => error instanceof StaleConnectionError,
    notifyConnectionFailed: () => {
      new Notice("Codex app-server connection failed.");
    },
  });

  return {
    coordinator: connectionCoordinator,
    inboundHandler,
    invalidateConnectionScope,
    deactivate: () => {
      active = false;
      subscription.unsubscribe();
      connection.updateThreadSubscriptions([]);
      connectionCoordinator.invalidate();
      inboundHandler.clearServerRequests("close");
    },
    refreshSharedThreads,
  };
}
