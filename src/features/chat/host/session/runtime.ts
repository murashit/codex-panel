import { Notice } from "obsidian";
import { errorMessage } from "../../../../domain/text/error-message";
import type { Thread } from "../../../../domain/threads/model";
import type { DeferredTask } from "../../../../shared/async/deferred-task";
import { createChatAppServerGateway } from "../../app-server/session-gateway";
import { createReconnectPanelCommand, type ReconnectPanelOptions } from "../../application/connection/reconnect-command";
import { createLocalIdSource, type LocalIdSource } from "../../application/local-id-source";
import { activePanelOperationDecision } from "../../application/panel-operation-policy";
import { createChatRuntimeSettingsCommands } from "../../application/runtime/settings-commands";
import { runtimeSnapshotForSession } from "../../application/runtime/snapshot";
import type { ChatSessionActor } from "../../application/state/actor";
import {
  activeThreadId,
  type ChatConnectionPhase,
  capturePanelTargetLease,
  panelTargetLeaseIsCurrent,
} from "../../application/state/model";
import type { ForkDraftPreparation } from "../../application/threads/fork-draft";
import { sideChatDraft } from "../../application/threads/fork-draft";
import { applyGoalChange } from "../../application/threads/goal-commands";
import { createThreadStartCommand } from "../../application/threads/thread-start-command";
import { collaborationModeIntentValue } from "../../domain/runtime/intent";
import { collaborationModeLabel as formatCollaborationModeLabel } from "../../domain/runtime/labels";
import { createStructuredSystemItem, createSystemItem } from "../../domain/thread-stream/factories/system-items";
import type { ThreadStreamNoticeSection } from "../../domain/thread-stream/items";
import { toolbarOutsidePointerHit } from "../../ui/toolbar/hit-test.dom";
import { ChatComposerController } from "../composer/controller";
import type { ChatPanelEnvironment } from "../contracts";
import { createVaultComposerAttachmentHandler } from "../obsidian/composer-attachments.obsidian";
import { obsidianFuzzyMatcher } from "../obsidian/fuzzy-search.obsidian";
import { VaultComposerContextReferenceProvider } from "../obsidian/vault-composer-context-reference-provider.obsidian";
import { VaultNoteCandidateProvider } from "../obsidian/vault-note-candidate-provider.obsidian";
import { createChatPanelRuntimeNotices } from "../runtime/notices";
import { createChatThreadStreamDependencies } from "../thread-stream/context.obsidian";
import type { ChatThreadStreamScrollBinding } from "../thread-stream/scroll-binding";
import { createToolbarUiActions } from "../toolbar/actions";
import { createSessionConnection } from "./connection";
import { createSessionSharedResources } from "./shared-resources";
import { createSessionThreadCommands, createSessionThreadFeatures, createSessionThreadFoundation } from "./thread";
import { createSessionThreadReadState } from "./thread-read-state";
import { createSessionTurn } from "./turn";

interface ChatPanelSessionStatus {
  set: (statusText: string, phase?: ChatConnectionPhase) => void;
  addSystemMessage: (text: string) => void;
  addStructuredSystemMessage: (text: string, details: ThreadStreamNoticeSection[]) => void;
  runPanelAction: (action: () => Promise<unknown>) => void;
}

interface ChatPanelSessionRuntimeHost {
  environment: ChatPanelEnvironment;
  sessionActor: ChatSessionActor;
  appServerWarmup: DeferredTask;
  threadStreamScrollBinding: ChatThreadStreamScrollBinding;
  getClosing: () => boolean;
  applyForkDraft: (preparation: ForkDraftPreparation) => Promise<void>;
  cancelForkDraft: () => void;
}

export function createChatPanelSessionRuntime(host: ChatPanelSessionRuntimeHost) {
  const { environment, sessionActor } = host;
  const sharedResources = createSessionSharedResources(environment.plugin, sessionActor);
  const localItemIds = createLocalIdSource();
  const resourceContext = environment.plugin.appServerContext;
  const connection = environment.plugin.appServerConnection.createLease();
  const currentClient = connection.currentClient;
  const appServer = createChatAppServerGateway({
    vaultPath: resourceContext.vaultPath,
    currentClient,
    recordThreadSubscription: connection.recordThreadSubscription,
  });
  const status = createSessionStatus(sessionActor, localItemIds);
  const threadReadState = createSessionThreadReadState({
    sessionActor,
    currentClient,
    isForeground: () => {
      const doc = environment.view.panelRoot()?.ownerDocument;
      return environment.obsidian.isForeground() && Boolean(doc?.hasFocus()) && doc?.visibilityState !== "hidden";
    },
  });
  const unsubscribeGoalChanges = environment.plugin.threadGoalQueries.observeChanges((threadId, previous, next) => {
    applyGoalChange(sessionActor, localItemIds, threadId, previous, next);
  });
  const refreshTabHeader = () => {
    host.environment.view.refreshTabHeader();
  };
  const notifyActiveThreadIdentityChanged = () => {
    refreshTabHeader();
    host.environment.obsidian.requestWorkspaceLayoutSave();
  };

  const threadFoundation = createSessionThreadFoundation(host, {
    appServer,
    status,
  });
  const invalidateThreadWork = (): void => {
    threadFeatures.invalidateActiveThreadWork();
  };
  const sessionConnection = createSessionConnection(
    {
      environment,
      sessionActor,
      canConnect: () => !host.getClosing(),
      invalidateThreadWork,
      refreshTabHeader,
    },
    {
      connection,
      ensureModels: () => sharedResources.ensureModels(),
      localItemIds,
      autoTitleCoordinator: threadFoundation.autoTitleCoordinator,
      threadReadState,
      status,
    },
  );
  const { coordinator: connectionCoordinator, inboundHandler } = sessionConnection;
  const ensureConnected = () => connectionCoordinator.ensureConnected();
  const ensureSubmissionConnected = async (): Promise<boolean> => {
    if (host.getClosing()) return false;
    await connectionCoordinator.ensureConnected();
    if (host.getClosing()) return false;
    return currentClient() !== null;
  };
  const runtimeSettings = createChatRuntimeSettingsCommands(
    {
      sessionActor,
      runtimeSettingsPort: appServer.runtimeSettings,
      runtimeSnapshotForState: (state) => runtimeSnapshotForSession(state, sharedResources),
      collaborationModeLabel: () => {
        const runtime = sessionActor.getSnapshot().context.runtime;
        return formatCollaborationModeLabel(
          collaborationModeIntentValue(runtime.pending.collaborationMode, runtime.active.collaborationMode),
        );
      },
      addSystemMessage: status.addSystemMessage,
    },
    environment.plugin.runtimeSettingsCommitQueue,
  );
  const runtimeProjection = createChatPanelRuntimeNotices({
    state: () => sessionActor.getSnapshot(),
    connected: () => connection.isConnected(),
    configuredCommand: () => environment.plugin.appServerContext.codexPath,
    vaultPath: () => environment.plugin.appServerContext.vaultPath,
    sharedResources,
  });
  const threadStart = createThreadStartCommand({
    withThreadActivation: (operation) => connection.withThreadActivation(null, operation),
    sessionActor,
    effects: appServer.threadStart,
    onThreadActivated: (hadTurns) => {
      threadFoundation.autoTitleCoordinator.resetThreadTurnPresence(hadTurns);
      notifyActiveThreadIdentityChanged();
    },
    hydrateCreatedFork: (threadId) =>
      threadFoundation.history.loadLatest(threadId, sessionActor.getSnapshot().context.threadStream.stableItems),
    runtimeSnapshotForState: (state) => runtimeSnapshotForSession(state, sharedResources),
    recordStartedThread: (thread) => {
      environment.plugin.threadFacts.apply({ type: "thread-upserted", thread });
    },
  });
  const threadFeatures = createSessionThreadFeatures(host, {
    appServer,
    ensureConnected,
    status,
    threadStart,
    foundation: threadFoundation,
    notifyActiveThreadIdentityChanged,
    withThreadActivation: connection.withThreadActivation,
  });
  const noteCandidateProvider = new VaultNoteCandidateProvider(environment.obsidian.app);
  const composerController = new ChatComposerController({
    fuzzyMatcher: obsidianFuzzyMatcher,
    noteCandidateProvider,
    contextReferenceProvider: new VaultComposerContextReferenceProvider(environment.obsidian.app, environment.obsidian.isForeground),
    attachmentHandler: createVaultComposerAttachmentHandler({
      app: environment.obsidian.app,
      attachmentFolder: () => environment.plugin.settings.attachmentFolder(),
    }),
    sessionActor,
    viewId: environment.obsidian.viewId,
    referenceActiveNoteOnSend: () => environment.plugin.settings.referenceActiveNoteOnSend(),
    sendShortcut: () => environment.plugin.settings.sendShortcut(),
    scrollThreadFromComposerEdges: () => environment.plugin.settings.scrollThreadFromComposerEdges(),
    runtimeActions: {
      requestModel: (modelId) => runtimeSettings.requestModelFromUi(modelId),
      requestReasoningEffort: (effort) => runtimeSettings.requestReasoningEffortFromUi(effort),
    },
    threadScrollFromComposer: (action) => {
      host.threadStreamScrollBinding.scrollFromComposer(action);
    },
    togglePlan: () => void runtimeSettings.toggleCollaborationMode(),
    toggleAutoReview: () => void runtimeSettings.toggleAutoReview(),
    toggleFast: () => void runtimeSettings.toggleFastMode(),
    canFocus: environment.obsidian.isForeground,
    onAttachmentError: (message) => {
      new Notice(message);
    },
    sharedResources,
  });
  const threadCommands = createSessionThreadCommands(host, {
    appServer,
    ensureConnected,
    status,
    composerController,
    foundation: threadFoundation,
    features: threadFeatures,
    applyForkDraft: host.applyForkDraft,
  });
  const reconnectHost = {
    sessionActor,
    resetConnectionScope: () => {
      connectionCoordinator.invalidate();
      invalidateThreadWork();
      sessionConnection.invalidateConnectionScope();
      connection.disconnect();
    },
    setStatus: (statusText: string, phase?: ChatConnectionPhase) => {
      status.set(statusText, phase);
    },
    ensureConnected,
    isConnected: () => connection.isConnected(),
    resumeThread: (threadId: string) => threadFeatures.activation.resumeThread(threadId),
    addSystemMessage: (text: string) => {
      status.addSystemMessage(text);
    },
  };
  const reconnectPanel = createReconnectPanelCommand(reconnectHost);
  const reconnect = async (options?: ReconnectPanelOptions) => {
    await reconnectPanel(options);
  };
  const turn = createSessionTurn(host, {
    localItemIds,
    appServer,
    ensureConnected: ensureSubmissionConnected,
    status,
    pendingRequests: inboundHandler.pendingRequests,
    threadLifecycle: threadFeatures,
    threadCommands: threadCommands.commands,
    navigation: threadCommands.navigation,
    composerInput: composerController.input,
    composerController,
    resolveFileReference: (target) => noteCandidateProvider.resolveFileReference(target),
    runtimeSettings,
    threadStart,
    goals: threadFeatures.goals,
    reconnect,
    runtimeProjection,
    sharedResources,
  });
  const toolbarActions = createToolbarUiActions({
    runPanelAction: status.runPanelAction,
    connectionCoordinator,
    reconnectCommand: reconnect,
    threadCommands: threadCommands.commands,
    goals: threadFeatures.goals,
    toolbarPanel: threadCommands.toolbarPanelActions,
    rename: threadFeatures.rename,
    navigation: threadCommands.navigation,
    loadMoreThreads: () => environment.plugin.threadCatalog.loadMoreActiveThreads(),
    openSideChat: () => {
      const state = sessionActor.getSnapshot();
      if (activePanelOperationDecision(state, "start-side-chat").kind !== "allowed") return;
      const threadId = activeThreadId(state);
      if (!threadId) return;
      const thread = environment.plugin.threadCatalog.activeThreadsSnapshot()?.find((item) => item.id === threadId);
      status.runPanelAction(() =>
        environment.plugin.workspace.openForkDraft(sideChatDraft(threadId, thread?.name ?? thread?.preview ?? null, state.context.runtime)),
      );
    },
    debugDetails: {
      sessionActor,
      connected: () => connection.isConnected(),
      vaultPath: () => environment.plugin.appServerContext.vaultPath,
      configuredCommand: () => environment.plugin.appServerContext.codexPath,
      runtimeConfig: () => sharedResources.runtimeConfigSnapshot(),
      rateLimit: () => sharedResources.rateLimitsSnapshot(),
      availableModels: () => sharedResources.modelsSnapshot() ?? [],
      metadataDiagnostics: () => sharedResources.metadataDiagnosticsSnapshot(),
      toolInventory: () => sharedResources.toolInventorySnapshot(activeThreadId(sessionActor.getSnapshot())),
    },
  });
  const toolbarDependencies = {
    connection: {
      connected: () => connection.isConnected(),
    },
    visibleThreadId: (threads: readonly Thread[], threadId: string | null) =>
      environment.plugin.threadCatalog.visibleThreadId(threads, threadId),
    settings: {
      vaultPath: () => environment.plugin.appServerContext.vaultPath,
      configuredCommand: () => environment.plugin.appServerContext.codexPath,
      archiveExportEnabled: () => environment.plugin.settings.archiveExportEnabled(),
    },
  };
  const goalDependencies = {
    sendShortcut: () => environment.plugin.settings.sendShortcut(),
    actions: threadFeatures.goals,
  };
  const threadStreamContext = createChatThreadStreamDependencies({
    panelId: environment.obsidian.viewId,
    app: environment.obsidian.app,
    owner: environment.obsidian.owner,
    sessionActor,
    vaultPath: environment.plugin.appServerContext.vaultPath,
    loadOlderTurns: () => void threadFoundation.history.loadOlder(),
    actions: {
      rollbackThread: (threadId) => {
        status.runPanelAction(() => threadCommands.commands.rollbackThread(threadId));
      },
      forkThreadFromTurn: (threadId, turnId, archiveSource) => {
        status.runPanelAction(() => threadCommands.commands.forkThreadFromTurn(threadId, turnId, archiveSource));
      },
      implementPlan: (itemId) => void turn.submissionCommands.planImplementation.implement(itemId),
      openThreadInAvailableView: (threadId) => {
        status.runPanelAction(() => environment.plugin.workspace.openThreadInAvailableView(threadId));
      },
      openThreadInNewView: (threadId) => {
        status.runPanelAction(() => environment.plugin.workspace.openThreadInNewView(threadId));
      },
      openTurnDiff: (state) => {
        status.runPanelAction(() => environment.plugin.workspace.openTurnDiff(state));
      },
    },
    requests: turn.pendingRequests,
  });
  const shell = {
    parts: {
      toolbar: {
        observeThreadListActivity: environment.plugin.observeThreadListActivity,
        dependencies: toolbarDependencies,
        actions: toolbarActions,
      },
      goal: goalDependencies,
      threadStream: {
        context: threadStreamContext,
        scrollPortBinding: host.threadStreamScrollBinding,
      },
      composer: {
        presenter: composerController,
        actions: {
          submit: () => void turn.submissionCommands.composerSubmit.submit(),
          cancelFork: host.cancelForkDraft,
        },
      },
    },
    closeToolbarPanelOnOutsidePointer: (event: PointerEvent) => {
      threadCommands.toolbarPanelActions.closeOnOutsidePointer({
        hit: toolbarOutsidePointerHit(event, environment.view.panelRoot(), environment.view.viewWindow()),
        renameEditing: threadFeatures.rename.isEditing(),
      });
    },
  };
  const refreshSharedThreads = (): Promise<void> => sessionConnection.refreshSharedThreads();
  let unsubscribeSharedThreads: (() => void) | null = null;
  const threadCatalogObserver = {
    subscribe: () => {
      unsubscribeSharedThreads?.();
      unsubscribeSharedThreads = environment.plugin.threadCatalog.observeActiveThreadsResult(() => {
        refreshTabHeader();
      });
    },
    unsubscribe: () => {
      unsubscribeSharedThreads?.();
      unsubscribeSharedThreads = null;
    },
  };

  const commands = {
    invalidateThreadWork,
    reconnect,
    refreshSharedThreads,
    startNewThread: (options?: { focus?: boolean }) => threadCommands.navigation.startNewThread(options),
  };

  return {
    threadReadState,
    connection: {
      manager: connection,
      coordinator: connectionCoordinator,
    },
    thread: {
      activation: threadFeatures.activation,
      identity: threadFeatures.identity,
      ensureRestoredThreadLoaded: threadFeatures.ensureRestoredThreadLoaded,
    },
    composer: {
      input: composerController.input,
      controller: composerController,
    },
    turn,
    shell,
    sharedResources,
    commands,
    observers: {
      threadCatalog: threadCatalogObserver,
    },
    dispose: async (unmount: () => void): Promise<void> => {
      threadReadState.dispose();
      sessionActor.send({ type: "panel.disposed" });
      try {
        sessionConnection.deactivate();
        commands.invalidateThreadWork();
        host.appServerWarmup.clear();
        threadCatalogObserver.unsubscribe();
        unsubscribeGoalChanges();
        threadFeatures.rename.invalidate();
        composerController.dispose();
        host.threadStreamScrollBinding.dispose();
        unmount();
      } finally {
        connection.disconnect();
      }
    },
  } as const;
}

function createSessionStatus(sessionActor: ChatSessionActor, localItemIds: LocalIdSource): ChatPanelSessionStatus {
  const addSystemMessage = (text: string): void => {
    sessionActor.send({
      type: "thread-stream.system-item-added",
      item: createSystemItem(localItemIds.next("system"), text),
    });
  };
  return {
    set: (statusText, phase) => {
      sessionActor.send({ type: "connection.status-set", statusText, ...(phase ? { phase } : {}) });
    },
    addSystemMessage,
    runPanelAction: (action) => {
      const target = capturePanelTargetLease(sessionActor.getSnapshot());
      void action().catch((error: unknown) => {
        if (panelTargetLeaseIsCurrent(sessionActor.getSnapshot(), target)) {
          addSystemMessage(errorMessage(error));
        }
      });
    },
    addStructuredSystemMessage: (text, details) => {
      sessionActor.send({
        type: "thread-stream.system-item-added",
        item: createStructuredSystemItem(localItemIds.next("system"), text, details),
      });
    },
  };
}
