import { Notice } from "obsidian";
import { errorMessage } from "../../../../domain/text/error-message";
import { archiveFailureMessage, notifyArchiveExport } from "../../../threads/ui/archive-feedback.obsidian";
import { recoverRolloutTokenUsage } from "../../app-server/mappers/rollout-token-usage";
import type { ChatAppServerGateway } from "../../app-server/session-gateway";
import type { ChatSessionActor } from "../../application/state/actor";
import { ThreadActivation } from "../../application/threads/activation";
import { type ActiveThreadIdentitySync, createActiveThreadIdentitySync } from "../../application/threads/active-thread-identity-sync";
import type { ForkDisplaySnapshot } from "../../application/threads/fork-display-snapshot";
import { type ForkDraftPreparation, sideChatDraft } from "../../application/threads/fork-draft";
import { createGoalCommands, type GoalCommands } from "../../application/threads/goal-commands";
import type { HistoryController } from "../../application/threads/history-controller";
import { createThreadCommands, type ThreadCommands, type ThreadCommandsHost } from "../../application/threads/thread-commands";
import { createThreadNavigationCommands, type ThreadNavigationCommands } from "../../application/threads/thread-navigation-commands";
import type { StartThread } from "../../application/threads/thread-start-command";
import type { ChatComposerController } from "../composer/controller";
import type { ChatPanelEnvironment } from "../contracts";
import { panelThreadTitle } from "../header/view-projection";
import { createToolbarPanelActions, type ToolbarPanelActions } from "../toolbar/actions";
import { createThreadRenameEditorActions, type ThreadRenameEditorActions } from "./rename-editor";

export interface SessionThreadLifecycle {
  activation: ThreadActivation;
  identity: ActiveThreadIdentitySync;
  ensureRestoredThreadLoaded: (displaySnapshot?: ForkDisplaySnapshot) => Promise<boolean>;
}

interface SessionThreadStatus {
  set: (statusText: string) => void;
  addSystemMessage: (text: string) => void;
}

interface SessionThreadHost {
  environment: ChatPanelEnvironment;
  sessionActor: ChatSessionActor;
  getClosing: () => boolean;
}

interface SessionThreadFeaturesInput {
  appServer: ChatAppServerGateway;
  ensureConnected: () => Promise<boolean>;
  status: SessionThreadStatus;
  startThread: StartThread;
  withThreadActivation: <T>(threadId: string, operation: () => Promise<T>) => Promise<T>;
  history: HistoryController;
  notifyActiveThreadIdentityChanged: () => void;
}

interface SessionThreadFeatures extends SessionThreadLifecycle {
  goals: GoalCommands;
  rename: ThreadRenameEditorActions;
}

interface SessionThreadCommandInput {
  applyForkDraft: (preparation: ForkDraftPreparation) => Promise<void>;
  appServer: ChatAppServerGateway;
  ensureConnected: () => Promise<boolean>;
  status: SessionThreadStatus;
  composerController: Pick<ChatComposerController, "focusComposer">;
  features: SessionThreadFeatures;
}

interface SessionThreadCommandsResult {
  commands: ThreadCommands;
  toolbarPanelActions: ToolbarPanelActions;
  openSideChat: (threadId: string, message?: string) => Promise<void>;
  navigation: ThreadNavigationCommands;
}

export function createSessionThreadFeatures(host: SessionThreadHost, input: SessionThreadFeaturesInput): SessionThreadFeatures {
  const { appServer, ensureConnected, status, startThread, history, notifyActiveThreadIdentityChanged } = input;
  const rename = createThreadRenameEditorActions(host.sessionActor, {
    ...host.environment.plugin.threadTitlePort,
    threadById: (id) => host.environment.plugin.threadCatalog.activeThreadsSnapshot()?.find((thread) => thread.id === id),
    renameThread: host.environment.plugin.threadMutations.renameThread,
    reportError: (error) => {
      new Notice(errorMessage(error));
    },
  });
  const activation = new ThreadActivation({
    withThreadActivation: (id, operation) =>
      input.withThreadActivation(id, () => host.environment.plugin.threadCatalog.withResumePublication(id, operation)),
    sessionActor: host.sessionActor,
    effects: appServer.threadResume,
    ensureConnected,
    history,
    closing: host.getClosing,
    notifyActiveThreadIdentityChanged,
    addSystemMessage: status.addSystemMessage,
    recoverTokenUsageFromRollout: (path) =>
      recoverRolloutTokenUsage(path, (filePath, options) => appServer.readFileBase64(filePath, options)),
  });
  const identity = createActiveThreadIdentitySync({
    sessionActor: host.sessionActor,
    notifyActiveThreadIdentityChanged,
  });

  const ensureRestoredThreadLoaded = (display?: ForkDisplaySnapshot) => activation.ensureRestoredThreadLoaded(display);
  const goals = createGoalCommands({
    sessionActor: host.sessionActor,
    effects: appServer.threadGoal,
    goalQueries: host.environment.plugin.threadGoalQueries,
    ensureConnected,
    startThread,
    ensureRestoredThreadLoaded,
    addSystemMessage: status.addSystemMessage,
  });

  return {
    goals,
    rename,
    identity,
    activation,
    ensureRestoredThreadLoaded,
  };
}

export function createSessionThreadCommands(host: SessionThreadHost, input: SessionThreadCommandInput): SessionThreadCommandsResult {
  const { appServer, ensureConnected, status, composerController, features } = input;
  const { environment, sessionActor } = host;
  const threadCommandsHost: ThreadCommandsHost = {
    sessionActor,
    mutations: {
      renameThread: (threadId, value) => environment.plugin.threadMutations.renameThread(threadId, value),
      setThreadPinned: (threadId, isPinned) => environment.plugin.threadMutations.setThreadPinned(threadId, isPinned),
      archiveThread: async (threadId, options) => {
        const result = await environment.plugin.threadMutations.archiveThread(threadId, options);
        notifyArchiveExport(result);
        if (result.kind !== "archived") {
          throw new Error(archiveFailureMessage(result));
        }
        return true;
      },
    },
    effects: appServer.threadCommands,
    ensureConnected,
    addSystemMessage: status.addSystemMessage,
    setStatus: status.set,
    openForkDraft: async (preparation, inNewPanel) => {
      if (inNewPanel) {
        await environment.plugin.workspace.openForkDraft(preparation);
        return;
      }
      await input.applyForkDraft(preparation);
    },
  };
  const commands = createThreadCommands(threadCommandsHost);
  const toolbarPanelActions = createToolbarPanelActions({
    sessionActor,
    threadCommands: commands,
  });
  const navigation = createThreadNavigationCommands({
    sessionActor,
    identity: features.identity,
    closeForThreadSelection: () => {
      toolbarPanelActions.closeForThreadSelection();
    },
    openThreadFromPanel: (threadId, originSwitchable) =>
      environment.plugin.workspace.openThreadFromPanel(threadId, environment.obsidian.viewId, originSwitchable),
    addSystemMessage: status.addSystemMessage,
    focusComposer: () => {
      composerController.focusComposer();
    },
  });
  return {
    commands,
    toolbarPanelActions,
    navigation,
    openSideChat(threadId, message) {
      const state = sessionActor.getSnapshot();
      const title = panelThreadTitle(state, environment.plugin.threadCatalog.activeThreadsSnapshot() ?? []);
      return environment.plugin.workspace.openForkDraft(sideChatDraft(threadId, title, state.context.runtime), message);
    },
  };
}
