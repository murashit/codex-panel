import { computed } from "@preact/signals";
import { Notice } from "obsidian";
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

export class ChatPanelSession implements ChatPanelHandle {
  private readonly sessionActor: ChatSessionActor = createChatSessionActor();
  private readonly runtime: ReturnType<typeof createChatPanelSessionRuntime>;

  private readonly stopObservingEphemeralDefault: () => void;
  private readonly appServerWarmup: DeferredTask;
  private readonly threadStreamScrollBinding: ChatThreadStreamScrollBinding = createChatThreadStreamScrollBinding();
  private opened = false;
  private readonly lifetime = new AbortController();
  private get closing() {
    return this.lifetime.signal.aborted;
  }
  private activitySubscription?: { unsubscribe(): void };
  private stopObservingCatalog?: () => void;
  private foregroundWindow: Window | null = null;
  private stopObservingForeground: (() => void) | null = null;

  constructor(
    private readonly environment: ChatPanelEnvironment,
    viewState: Record<string, unknown> | null = null,
  ) {
    this.appServerWarmup = new DeferredTask(() => this.viewWindow(), 0);
    this.runtime = this.createSessionRuntime();
    if (viewState) {
      this.applyViewState(viewState);
    }
    this.stopObservingEphemeralDefault = computed(() => environment.plugin.settings().newConversationsEphemeral).subscribe((ephemeral) => {
      this.sessionActor.send({ type: "panel.ephemeral-default-set", ephemeral });
    });
  }

  displayTitle(): string {
    const draft = forkDraft(this.state);
    if (draft) return draft.kind === "side-chat" ? "Side chat" : "Fork draft";
    if (isSideChatLifetime(activeThreadState(this.state)?.lifetime)) return "Side chat";
    const threadId = panelThreadId(this.state);
    return threadId ? threadWindowTitle(threadId, this.threadTitle(threadId)) : "Codex";
  }

  persistedState(): Record<string, unknown> {
    if (activeThreadState(this.state)?.lifetime.kind === "ephemeral") return chatPanelViewState();
    if (panelThreadProvenance(this.state)?.kind === "subagent") return chatPanelViewState();
    const threadId = panelThreadId(this.state);
    if (!threadId) return chatPanelViewState();

    return chatPanelViewState(threadId, this.threadTitle(threadId));
  }

  applyViewState(state: unknown): void {
    const restoredState = parseChatPanelViewState(state);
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
        state.matches({ display: { empty: "ready" } }) &&
        !state.hasTag("resuming") &&
        !state.context.pendingSubmission &&
        !state.context.inputClaim &&
        state.context.composer.draft.trim().length === 0 &&
        state.context.ui.goalEditor === null,
    };
  }

  async applyForkDraft(preparation: ForkDraftPreparation, initialMessage?: string): Promise<boolean> {
    if (this.closing || !canSwitchToThread(this.state, null)) return false;
    this.sessionActor.send({ type: "panel.fork-draft-applied", preparation });
    this.environment.view.refreshTabHeader();
    this.environment.obsidian.requestWorkspaceLayoutSave();
    const text = initialMessage?.trim();
    if (!text) return true;
    if (preparation.draft.kind !== "side-chat") return this.runtime.turn.sendText(text);
    // Closing this child must release the command in the parent even if Codex is still creating the fork.
    return new Promise<boolean>((resolve, reject) => {
      const stop = listenDomEvent(
        this.lifetime.signal,
        "abort",
        () => {
          resolve(false);
        },
        { once: true },
      );
      void this.runtime.turn.sendText(text).then(resolve, reject).finally(stop);
    });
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
      if (
        state.context.composer.draft !== (draft.initialPrompt ?? "") &&
        !(await confirmForkDiscard(this.environment.obsidian.app, this.lifetime.signal))
      )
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
        this.sessionActor.send({ type: "panel.cancellation-finished", revision: target.revision });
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
    this.runtime.thread.applyThreadUnavailable(threadId);
  }

  applyThreadRenamed(threadId: string, name: string | null): void {
    this.runtime.thread.identity.applyThreadRenameToActiveIdentity(threadId, name);
  }

  open(): void {
    if (this.opened || this.closing) return;
    this.opened = true;
    let previous = panelActivity(this.state);
    this.activitySubscription = this.sessionActor.subscribe((state) => {
      const next = panelActivity(state);
      const change = panelActivityChange(previous, next);
      if (!change) return;
      previous = next;
      this.environment.plugin.workspace.notifyPanelActivityChanged(change);
    });
    this.environment.plugin.workspace.notifyPanelActivityChanged("ownership");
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
      this.runtime.shell.closeToolbarPanelOnOutsidePointer(event);
    });
    this.stopObservingCatalog = this.runtime.sharedResources.display.threads.subscribe(() => {
      this.environment.view.refreshTabHeader();
    });
    this.mountShell();
    this.scheduleWarmup();
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.lifetime.abort();
    this.stopObservingEphemeralDefault();
    this.activitySubscription?.unsubscribe();
    this.stopObservingCatalog?.();
    const disposal = this.runtime.dispose(() => {
      unmountChatPanelShell(this.environment.view.panelRoot());
    });
    try {
      this.stopObservingForeground?.();
      this.stopObservingForeground = null;
      this.foregroundWindow = null;
      this.environment.plugin.workspace.notifyPanelActivityChanged("ownership");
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

  private mountShell(): void {
    const root = this.environment.view.panelRoot();
    if (!root) return;
    renderChatPanelShell(root, {
      sessionActor: this.sessionActor,
      setNewConversationEphemeral: (ephemeral) => {
        this.sessionActor.send({ type: "panel.ephemeral-choice-set", ephemeral });
      },
      resources: this.runtime.sharedResources.display,
      toolInventoryQueries: this.environment.plugin.toolInventoryQueries,
      threadGoalQueries: this.environment.plugin.threadGoalQueries,
      toolbarVisible: () => this.environment.plugin.settings().showToolbar,
      parts: this.runtime.shell.parts,
    });
  }

  private scheduleWarmup(): void {
    const shouldWarmup = (): boolean => this.opened && !this.closing && !this.runtime.connection.manager.isConnected();
    if (!shouldWarmup()) return;

    this.appServerWarmup.schedule(() => {
      if (!shouldWarmup()) return;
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

  private threadTitle(threadId: string): string | null {
    const catalogThread = this.environment.plugin.threadCatalog.activeThreadsSnapshot()?.find((thread) => thread.id === threadId);
    const thread = catalogThread ?? activeThreadState(this.state);
    return thread ? threadMeaningfulTitle(thread) : (awaitingResumeThreadState(this.state)?.fallbackTitle ?? null);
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

function panelActivity(state: ChatSessionSnapshot) {
  return {
    threadId: panelThreadId(state),
    turnBusy: state.hasTag("turn-busy"),
    unread: state.context.threadReadReceipt?.unread ?? false,
    pending: hasPendingRequests(pendingRequestCountsFromQueues(state.context.requests)),
  };
}

function panelActivityChange(previous: ReturnType<typeof panelActivity>, next: ReturnType<typeof panelActivity>) {
  if (previous.threadId !== next.threadId) return "ownership";
  if (previous.turnBusy !== next.turnBusy || previous.pending !== next.pending || previous.unread !== next.unread) return "status";
  return null;
}
