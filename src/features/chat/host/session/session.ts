import { Notice } from "obsidian";
import { createActor, setup } from "xstate";
import { codexTextInput } from "../../../../domain/input/input";
import { errorMessage } from "../../../../domain/text/error-message";
import { threadMeaningfulTitle, threadWindowTitle } from "../../../../domain/threads/title";
import { DeferredTask } from "../../../../shared/async/deferred-task";
import { disposeDomListeners, listenDomEvent } from "../../../../shared/ui/events.dom";
import { type ChatSessionActor, createChatSessionActor, sessionReply } from "../../application/state/actor";
import {
  activeThreadState,
  awaitingResumeThreadState,
  type ChatSessionSnapshot,
  capturePanelTargetLease,
  forkDraft,
  isSideChatLifetime,
  panelTargetLeaseIsCurrent,
  panelThreadId,
  panelThreadProvenance,
} from "../../application/state/model";
import type { ForkDisplaySnapshot } from "../../application/threads/fork-display-snapshot";
import type { ForkDraftPreparation } from "../../application/threads/fork-draft";
import { canSwitchToThread } from "../../application/threads/thread-switching";
import { hasPendingRequests, pendingRequestCountsFromQueues } from "../../domain/pending-requests/aggregate";
import { confirmForkDiscard } from "../composer/confirm-fork-discard.obsidian";
import type { ChatPanelEnvironment, ChatPanelHandle, ChatWorkspacePanelSnapshot } from "../contracts";
import { renderChatPanelShell, unmountChatPanelShell } from "../shell/render.dom";
import { type ChatThreadStreamScrollBinding, createChatThreadStreamScrollBinding } from "../thread-stream/scroll-binding";
import { chatPanelViewState, parseChatPanelViewState } from "../view-state";
import { createChatPanelSessionRuntime } from "./runtime";

const lifetimeTypes: { events?: { type: "open" } | { type: "close" } } = {};
const lifetimeMachine = setup({ types: lifetimeTypes }).createMachine({
  initial: "created",
  on: { close: ".closed" },
  states: {
    created: { on: { open: "open" } },
    open: {},
    closed: { type: "final" },
  },
});

export class ChatPanelSession implements ChatPanelHandle {
  private readonly sessionActor: ChatSessionActor = createChatSessionActor();
  private readonly runtime: ReturnType<typeof createChatPanelSessionRuntime>;

  private readonly appServerWarmup: DeferredTask;
  private readonly threadStreamScrollBinding: ChatThreadStreamScrollBinding = createChatThreadStreamScrollBinding();
  private readonly lifetime = createActor(lifetimeMachine).start();
  private get closing() {
    return this.lifetime.getSnapshot().status === "done";
  }
  private observedPanelActivity: PanelActivity | null = null;
  private unsubscribePanelActivity: (() => void) | null = null;
  private foregroundWindow: Window | null = null;
  private stopObservingForeground: (() => void) | null = null;

  constructor(
    private readonly environment: ChatPanelEnvironment,
    viewState: Record<string, unknown> | null = null,
  ) {
    this.appServerWarmup = new DeferredTask(() => this.viewWindow(), 0);
    this.sessionActor.send({ type: "panel.ephemeral-default-set", ephemeral: environment.plugin.settings.newConversationsEphemeral() });
    this.runtime = this.createSessionRuntime();
    if (viewState) {
      this.applyViewState(viewState);
    }
  }

  displayTitle(): string {
    const draft = forkDraft(this.state);
    if (draft) return draft.kind === "side-chat" ? "Side chat" : "Fork draft";
    if (isSideChatLifetime(activeThreadState(this.state)?.lifetime)) return "Side chat";
    return threadWindowTitle(panelThreadId(this.state), this.sharedThreads(), this.activeThreadTitle() ?? this.restoredThreadTitle());
  }

  persistedState(): Record<string, unknown> {
    if (activeThreadState(this.state)?.lifetime?.kind === "ephemeral") return chatPanelViewState();
    if (panelThreadProvenance(this.state)?.kind === "subagent") return chatPanelViewState();
    const threadId = panelThreadId(this.state);
    if (!threadId) return chatPanelViewState();

    return chatPanelViewState(threadId, this.restoredThreadTitle() ?? this.activeThreadTitle());
  }

  applyViewState(state: unknown): void {
    const restoredState = parseChatPanelViewState(state);
    this.runtime.commands.invalidateThreadWork();
    if (restoredState.kind === "thread") {
      this.sessionActor.send({
        type: "panel.restored-thread-applied",
        threadId: restoredState.threadId,
        fallbackTitle: restoredState.fallbackTitle,
      });
      this.environment.view.refreshTabHeader();
      return;
    }

    this.sessionActor.send({ type: "panel.view-state-cleared" });
    this.environment.view.refreshTabHeader();
    this.scheduleWarmup();
  }

  refreshSettings(): void {
    this.sessionActor.send({
      type: "panel.ephemeral-default-set",
      ephemeral: this.environment.plugin.settings.newConversationsEphemeral(),
    });
    this.mountOrRepairShell();
  }

  refreshSharedThreads(): Promise<void> {
    return this.runtime.commands.refreshSharedThreads();
  }

  openPanelSnapshot(): ChatWorkspacePanelSnapshot {
    const state = this.state;
    const activity = panelActivity(state);
    return {
      viewId: this.environment.obsidian.viewId,
      ...activity,
      threadId: this.closing ? null : activity.threadId,
      availableForReuse:
        !this.closing &&
        state.matches({ empty: "ready" }) &&
        state.context.resumeAttempt?.phase !== "loading" &&
        !state.context.pendingSubmission &&
        !state.context.inputClaim &&
        state.context.composer.draft.trim().length === 0 &&
        state.context.ui.goalEditor === null,
    };
  }

  async applyForkDraft(preparation: ForkDraftPreparation, initialMessage?: string): Promise<boolean> {
    if (this.closing || !canSwitchToThread(this.state, null)) return false;
    this.runtime.commands.invalidateThreadWork();
    this.sessionActor.send({ type: "panel.fork-draft-applied", preparation });
    this.environment.view.refreshTabHeader();
    this.environment.obsidian.requestWorkspaceLayoutSave();
    const text = initialMessage?.trim();
    if (!text) return true;
    const submissionClaim = await this.runtime.composer.input.claimTextSubmission(text);
    if (!submissionClaim) return false;
    return this.runtime.turn.submissionCommands.sendTurnText({ preparedInput: { text, input: codexTextInput(text) }, submissionClaim });
  }

  private async cancelForkDraft(): Promise<void> {
    const state = this.state;
    const draft = forkDraft(state);
    const cancel = { type: "panel.cancellation-started", revision: state.context.panelTargetRevision } as const;
    if (!draft || !state.can(cancel)) return;
    const target = capturePanelTargetLease(state);
    const isCurrent = () => !this.closing && panelTargetLeaseIsCurrent(this.state, target);
    const receipt = sessionReply(false);
    this.sessionActor.send({
      ...cancel,
      onAccepted: receipt.resolve,
    });
    if (!(await receipt.afterDispatch((accepted) => accepted)) || !isCurrent()) return;
    try {
      if (state.context.composer.draft !== (draft.initialPrompt ?? "") && !(await confirmForkDiscard(this.environment.obsidian.app)))
        return;
      if (
        !isCurrent() ||
        this.state.context.composer.draft !== state.context.composer.draft ||
        this.state.context.composer.attachmentSavePending
      )
        return;
      const returned = await this.environment.plugin.workspace.returnFromForkDraft(
        draft.sourceThreadId,
        this.environment.obsidian.viewId,
        isCurrent,
      );
      if (!returned && isCurrent()) new Notice("Could not return to the source thread. Your draft was kept.");
    } catch (error) {
      if (isCurrent()) new Notice(`Could not return to the source thread: ${errorMessage(error)}`);
    } finally {
      if (isCurrent()) {
        this.sessionActor.send({ type: "panel.operation-finished", revision: target.revision });
        this.focusComposer();
      }
    }
  }

  async activateThread(threadId?: string, options: { focus?: boolean; displaySnapshot?: ForkDisplaySnapshot } = {}): Promise<boolean> {
    const hasTarget = threadId !== undefined || awaitingResumeThreadState(this.state) !== null;
    const activated = await this.runtime.thread.activation.activate(threadId, options.displaySnapshot);
    if ((activated || !hasTarget) && options.focus !== false) this.focusComposer();
    return activated;
  }

  focusComposer(options: { force?: boolean } = {}): void {
    this.runtime.composer.controller.focusComposer(options);
  }

  applyThreadUnavailable(threadId: string): void {
    this.runtime.thread.identity.applyThreadUnavailableToActiveIdentity(threadId);
  }

  applyThreadRenamed(threadId: string, name: string | null): void {
    this.runtime.thread.identity.applyThreadRenameToActiveIdentity(threadId, name);
  }

  open(): void {
    if (!this.lifetime.getSnapshot().can({ type: "open" })) return;
    this.lifetime.send({ type: "open" });
    this.observePanelActivity();
    const activate = () => {
      this.observeForegroundWindow();
      this.runtime.threadReadState.activate();
    };
    const workspace = this.environment.obsidian.app.workspace;
    this.environment.obsidian.registerEvent(workspace.on("active-leaf-change", activate));
    this.environment.obsidian.registerEvent(
      workspace.on("layout-change", () => {
        if (this.observeForegroundWindow()) this.runtime.threadReadState.activate();
      }),
    );
    activate();
    this.environment.obsidian.registerPointerDown((event) => {
      this.closeToolbarPanelOnOutsidePointer(event);
    });
    this.runtime.observers.threadCatalog.subscribe();
    this.mountOrRepairShell();
    this.scheduleWarmup();
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.lifetime.send({ type: "close" });
    const disposal = this.runtime.dispose(() => {
      unmountChatPanelShell(this.environment.view.panelRoot());
    });
    try {
      this.stopObservingForeground?.();
      this.stopObservingForeground = null;
      this.foregroundWindow = null;
      this.unsubscribePanelActivity?.();
      this.unsubscribePanelActivity = null;
      this.observedPanelActivity = null;
      this.notifyPanelActivityChanged();
      this.viewWindow().setTimeout(() => {
        this.notifyPanelActivityChanged();
      }, 0);
    } finally {
      try {
        await disposal;
      } finally {
        this.sessionActor.stop();
      }
    }
  }

  setComposerText(text: string): void {
    this.runtime.composer.input.setDraft(text, { focus: true });
  }

  async connect(): Promise<void> {
    await this.runtime.connection.coordinator.ensureHydrated();
  }

  async startNewThread(options: { focus?: boolean } = {}): Promise<void> {
    await this.runtime.commands.startNewThread(options);
  }

  private get state(): ChatSessionSnapshot {
    return this.sessionActor.getSnapshot();
  }

  private mountOrRepairShell(): void {
    const root = this.environment.view.panelRoot();
    if (!root) return;
    renderChatPanelShell(root, {
      sessionActor: this.sessionActor,
      setNewConversationEphemeral: (ephemeral) => {
        this.sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral });
      },
      metadata: this.runtime.sharedResources,
      toolInventoryQueries: this.environment.plugin.toolInventoryQueries,
      threadGoalQueries: this.environment.plugin.threadGoalQueries,
      threadCatalog: this.environment.plugin.threadCatalog,
      showToolbar: this.environment.plugin.settings.showToolbar(),
      parts: this.runtime.shell.parts,
    });
  }

  private scheduleWarmup(): void {
    const shouldWarmup = (): boolean => this.lifetime.getSnapshot().matches("open") && !this.runtime.connection.manager.isConnected();
    if (!shouldWarmup()) return;

    this.appServerWarmup.schedule(() => {
      if (!shouldWarmup() || this.closing) return;
      void this.runtime.connection.coordinator.ensureHydrated();
    });
  }

  private observeForegroundWindow(): boolean {
    if (this.closing) return false;
    const win = this.viewWindow();
    if (win === this.foregroundWindow) return false;
    this.stopObservingForeground?.();
    this.foregroundWindow = win;
    const activate = () => {
      this.runtime.threadReadState.activate();
    };
    this.stopObservingForeground = disposeDomListeners(
      listenDomEvent(win, "focus", activate),
      listenDomEvent(win.document, "visibilitychange", activate),
    );
    return true;
  }

  private viewWindow(): Window {
    return this.environment.view.viewWindow() ?? window;
  }

  private closeToolbarPanelOnOutsidePointer(event: PointerEvent): void {
    this.runtime.shell.closeToolbarPanelOnOutsidePointer(event);
  }

  private observePanelActivity(): void {
    this.unsubscribePanelActivity?.();
    this.observedPanelActivity = panelActivity(this.state);
    const subscription = this.sessionActor.subscribe(() => {
      const next = panelActivity(this.state);
      if (panelActivityEquals(this.observedPanelActivity, next)) return;
      this.observedPanelActivity = next;
      this.notifyPanelActivityChanged();
    });
    this.unsubscribePanelActivity = () => {
      subscription.unsubscribe();
    };
    this.notifyPanelActivityChanged();
  }

  private notifyPanelActivityChanged(): void {
    this.environment.plugin.workspace.notifyPanelActivityChanged();
  }

  private activeThreadTitle(): string | null {
    const activeThread = activeThreadState(this.state);
    if (!activeThread) return null;
    const threadId = activeThread.id;
    const thread = this.sharedThreads().find((item) => item.id === threadId);
    return thread ? threadMeaningfulTitle(thread) : threadMeaningfulTitle(activeThread);
  }

  private restoredThreadTitle(): string | null {
    const restoredThread = awaitingResumeThreadState(this.state);
    if (!restoredThread) return null;
    const listedThread = this.sharedThreads().find((thread) => thread.id === restoredThread.threadId);
    return listedThread ? threadMeaningfulTitle(listedThread) : restoredThread.fallbackTitle;
  }

  private sharedThreads() {
    return this.environment.plugin.threadCatalog.activeThreadsSnapshot() ?? [];
  }

  private createSessionRuntime(): ReturnType<typeof createChatPanelSessionRuntime> {
    return createChatPanelSessionRuntime({
      environment: this.environment,
      sessionActor: this.sessionActor,
      appServerWarmup: this.appServerWarmup,
      threadStreamScrollBinding: this.threadStreamScrollBinding,
      getClosing: () => this.closing,
      applyForkDraft: async (preparation) => {
        await this.applyForkDraft(preparation);
      },
      cancelForkDraft: () => void this.cancelForkDraft(),
    });
  }
}

interface PanelActivity {
  readonly threadId: string | null;
  readonly turnBusy: boolean;
  readonly pending: boolean;
  readonly unread: boolean;
}

function panelActivity(state: ChatSessionSnapshot): PanelActivity {
  return {
    threadId: panelThreadId(state),
    turnBusy: state.hasTag("turn-busy"),
    unread: state.context.threadReadReceipt?.unread ?? false,
    pending: hasPendingRequests(pendingRequestCountsFromQueues(state.context.requests)),
  };
}

function panelActivityEquals(left: PanelActivity | null, right: PanelActivity): boolean {
  return (
    left !== null &&
    left.threadId === right.threadId &&
    left.turnBusy === right.turnBusy &&
    left.pending === right.pending &&
    left.unread === right.unread
  );
}
