import { Notice } from "obsidian";
import { readLatestThreadTurnId } from "../../../../app-server/services/threads";
import type { ToolInventorySnapshot } from "../../../../domain/runtime/tool-inventory";
import { notifyArchiveExport } from "../../../threads/ui/archive-feedback.obsidian";
import type { ChatAppServerGateway } from "../../app-server/session-gateway";
import type { ComposerInput } from "../../application/composer/input";
import type { NoteCandidateProvider } from "../../application/composer/note-context";
import type { ReconnectPanelOptions } from "../../application/connection/reconnect-command";
import type { LocalIdSource } from "../../application/local-id-source";
import type { PendingRequests } from "../../application/pending-requests/controller";
import type { ChatRuntimeSettingsCommands } from "../../application/runtime/settings-commands";
import type { ChatSessionActor } from "../../application/state/actor";
import { activeThreadId } from "../../application/state/model";
import { type ComposerSubmitCommandHost, submitComposer } from "../../application/submission/composer-submit-command";
import { implementPlan, type PlanImplementationHost } from "../../application/submission/plan-implementation";
import { submitText } from "../../application/submission/submission-workflow";
import type { GoalCommands } from "../../application/threads/goal-commands";
import type { ThreadCommands } from "../../application/threads/thread-commands";
import type { ThreadNavigationCommands } from "../../application/threads/thread-navigation-commands";
import type { StartThread } from "../../application/threads/thread-start-command";
import type { ThreadStreamNoticeSection } from "../../domain/thread-stream/items";
import type { ChatComposerController } from "../composer/controller";
import type { ChatPanelEnvironment } from "../contracts";
import { readWebUrl } from "../obsidian/web-context.obsidian";
import type { ChatPanelRuntimeNotices } from "../runtime/notices";
import { createPendingRequestActions, type PendingRequestActions } from "../thread-stream/pending-request-actions";
import type { SessionThreadLifecycle } from "./thread";

interface SessionTurnStatus {
  set: (statusText: string) => void;
  addSystemMessage: (text: string) => void;
  addStructuredSystemMessage: (text: string, details: ThreadStreamNoticeSection[]) => void;
}

interface SessionTurnHost {
  environment: ChatPanelEnvironment;
  sessionActor: ChatSessionActor;
  threadStreamScrollBinding: {
    showLatest(): void;
  };
}

export interface SessionTurn {
  pendingRequests: PendingRequestActions;
  sendText(text: string): Promise<boolean>;
  implementPlan(itemId: string): Promise<void>;
  submitComposer(): Promise<void>;
}

interface SessionTurnInput {
  localItemIds: LocalIdSource;
  appServer: ChatAppServerGateway;
  ensureConnected: () => Promise<boolean>;
  status: SessionTurnStatus;
  pendingRequests: PendingRequests;
  threadLifecycle: SessionThreadLifecycle;
  threadCommands: ThreadCommands;
  navigation: ThreadNavigationCommands;
  openSideChat: (threadId: string, message?: string) => Promise<void>;
  composerInput: ComposerInput;
  composerController: Pick<ChatComposerController, "hasFocus" | "focusComposer">;
  resolveFileReference: NoteCandidateProvider["resolveFileReference"];
  runtimeSettings: ChatRuntimeSettingsCommands;
  startThread: StartThread;
  goals: GoalCommands;
  reconnect: (options?: ReconnectPanelOptions) => Promise<void>;
  runtimeProjection: ChatPanelRuntimeNotices;
  sharedResources: {
    ensureToolInventory(threadId: string | null): Promise<ToolInventorySnapshot>;
  };
}

export function createSessionTurn(host: SessionTurnHost, input: SessionTurnInput): SessionTurn {
  const {
    localItemIds,
    appServer,
    ensureConnected,
    status,
    pendingRequests: requestController,
    threadLifecycle,
    threadCommands,
    navigation,
    composerInput,
    composerController,
    resolveFileReference,
    runtimeSettings,
    startThread,
    goals,
    reconnect,
    runtimeProjection,
    sharedResources,
  } = input;
  const pendingRequests = createPendingRequestActions({
    sessionActor: host.sessionActor,
    requests: requestController,
    composerHasFocus: () => composerController.hasFocus(),
    focusComposer: () => {
      composerController.focusComposer();
    },
  });
  const referThread = appServer.threadReferences({
    resolveFileReference,
  });
  const submissionHost: ComposerSubmitCommandHost & PlanImplementationHost = {
    sessionActor: host.sessionActor,
    connectionAvailable: () => appServer.connectionAvailable(),
    listedThreads: () => host.environment.plugin.threadCatalog.activeThreadsSnapshot() ?? [],
    referThread,
    readWebUrl: (url, message, snapshot, isCurrent) =>
      readWebUrl(
        {
          resolveFileReference,
          viewWindow: host.environment.view.viewWindow,
          ...(isCurrent ? { isCurrent } : {}),
        },
        url,
        message,
        snapshot,
      ),
    startNewThread: () => navigation.startNewThread(),
    resumeThread: (threadId) => navigation.selectThread(threadId),
    threadCommands,
    reconnect,
    openSideChat: input.openSideChat,
    runtimeSettings,
    goals,
    addSystemMessage: status.addSystemMessage,
    addStructuredSystemMessage: status.addStructuredSystemMessage,
    statusDetails: runtimeProjection.statusDetails,
    permissionDetails: runtimeProjection.permissionDetails,
    connectionDiagnosticDetails: runtimeProjection.connectionDiagnosticDetails,
    toolInventoryDetails: async () => {
      const threadId = activeThreadId(host.sessionActor.getSnapshot());
      await sharedResources.ensureToolInventory(threadId);
      return runtimeProjection.toolInventoryDetails();
    },
    modelStatusDetails: runtimeProjection.modelStatusDetails,
    effortStatusDetails: runtimeProjection.effortStatusDetails,
    forkReplacement: {
      beginPublication: (sourceThreadId, mode) => host.environment.plugin.threadCatalog.beginReplacement(sourceThreadId, mode),
      latestTurnId: (sourceThreadId) =>
        host.environment.plugin.appServerConnection.withClient((client) => readLatestThreadTurnId(client, sourceThreadId)),
      archiveSource: async (sourceThreadId, saveMarkdown) => {
        const result = await host.environment.plugin.threadMutations.archiveThread(sourceThreadId, { saveMarkdown });
        notifyArchiveExport(result);
        return result.kind === "archived";
      },
      notify: (message) => {
        new Notice(message);
      },
    },
    localItemIds,
    turnPort: appServer.turn,
    ensureConnected,
    ensureRestoredThreadLoaded: threadLifecycle.ensureRestoredThreadLoaded,
    startThread,
    applyPendingThreadSettings: () => runtimeSettings.applyPendingThreadSettings(),
    setStatus: status.set,

    composer: composerInput,
    resolveFileReference,
    requestDefaultCollaborationModeForNextTurn: () => {
      runtimeSettings.requestDefaultCollaborationModeForNextTurn();
    },
    showLatest: () => {
      host.threadStreamScrollBinding.showLatest();
    },
  };
  return {
    pendingRequests,
    sendText: (text) => submitText(submissionHost, text),
    implementPlan: (itemId) => implementPlan(submissionHost, itemId),
    submitComposer: () => submitComposer(submissionHost),
  };
}
