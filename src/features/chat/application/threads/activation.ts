import type { ThreadTokenUsage } from "../../../../domain/runtime/usage";
import { errorMessage } from "../../../../domain/text/error-message";
import type { Thread, ThreadActivationSnapshot } from "../../../../domain/threads/model";
import type { ThreadHistoryPage } from "../../domain/thread-stream/history";
import { type ChatSessionActor, sessionReply } from "../state/actor";
import { resumedThreadAction } from "../state/events";
import {
  type ActiveThreadTarget,
  activeThreadState,
  activeThreadTargetIsCurrent,
  awaitingResumeThreadState,
  capturePanelTargetLease,
  type LoadingResume,
  type PanelTargetLease,
  panelTargetLeaseIsCurrent,
  resumedTarget,
  type ThreadResumeActivation,
} from "../state/model";
import { threadStreamIsEmpty } from "../state/thread-stream";
import type { ForkDisplaySnapshot } from "./fork-display-snapshot";
import type { HistoryController } from "./history-controller";
import { canSwitchToThread } from "./thread-switching";

export interface ThreadResumeSnapshot {
  activation: ThreadActivationSnapshot;
  rolloutPath: string | null;
  initialHistoryPage: ThreadHistoryPage | null;
  activeTurnId: string | null;
}

export interface ThreadResumeEffects {
  resumeThread(threadId: string, adopt: (snapshot: ThreadResumeSnapshot) => void): Promise<void>;
}

export interface ThreadActivationHost {
  sessionActor: ChatSessionActor;
  history: HistoryController;
  effects: ThreadResumeEffects;
  ensureConnected: () => Promise<boolean>;
  withThreadActivation<T>(threadId: string, operation: () => Promise<T>): Promise<T>;
  closing: () => boolean;
  resetThreadTurnPresence: (hadTurns: boolean) => void;
  notifyActiveThreadIdentityChanged: () => void;
  recordResumedThread: (thread: Thread) => void;
  addSystemMessage: (text: string) => void;
  recoverTokenUsageFromRollout?: (path: string) => Promise<ThreadTokenUsage | null>;
}

export class ThreadActivation {
  constructor(private readonly host: ThreadActivationHost) {}

  invalidate(): void {
    this.host.sessionActor.send({ type: "resume.invalidated" });
  }

  async activate(threadId?: string, displaySnapshot?: ForkDisplaySnapshot): Promise<boolean> {
    const target = threadId ?? awaitingResumeThreadState(this.host.sessionActor.getSnapshot())?.threadId;
    if (!target) return false;
    const result = await this.requestResume(target, threadId === undefined ? "focus" : "select", displaySnapshot);
    return result?.hydrate() ?? false;
  }

  async ensureRestoredThreadLoaded(displaySnapshot?: ForkDisplaySnapshot): Promise<boolean> {
    const restored = awaitingResumeThreadState(this.host.sessionActor.getSnapshot());
    if (!restored) return true;
    const adoption = await this.resumeThread(restored.threadId, displaySnapshot);
    return adoption?.hydrate() ?? false;
  }

  // Reconnect releases the subscription boundary before the shared hydration starts.
  resumeThread(threadId: string, displaySnapshot?: ForkDisplaySnapshot): Promise<ThreadResumeActivation | null> {
    return this.requestResume(threadId, "restore", displaySnapshot);
  }

  private requestResume(threadId: string, intent: "select" | "restore" | "focus", displaySnapshot?: ForkDisplaySnapshot) {
    const state = this.host.sessionActor.getSnapshot();
    const id = Symbol(threadId);
    const panelTarget = capturePanelTargetLease(state);
    let adopt!: (value: Promise<ThreadResumeActivation | null> | ThreadResumeActivation | null) => void;
    const adoption = new Promise<ThreadResumeActivation | null>((resolve) => {
      adopt = resolve;
    });
    const attempt: LoadingResume = { id, threadId, phase: "loading", adoption };
    const owner = sessionReply<LoadingResume | "current" | null>(null);
    this.host.sessionActor.send({ type: "resume.requested", intent, attempt, revision: panelTarget.revision, reply: owner.resolve });
    return owner.afterDispatch((selected) => {
      if (selected === "current") return { hydrate: () => Promise.resolve(true) };
      if (
        !selected &&
        !this.host.closing() &&
        panelTargetLeaseIsCurrent(this.host.sessionActor.getSnapshot(), panelTarget) &&
        !canSwitchToThread(this.host.sessionActor.getSnapshot(), threadId)
      ) {
        this.host.addSystemMessage("Finish or interrupt the current turn before switching threads.");
      }
      if (selected !== attempt) return selected?.adoption ?? null;
      adopt(this.adopt(attempt, panelTarget, displaySnapshot));
      return adoption;
    });
  }

  private async adopt(
    attempt: LoadingResume,
    panelTarget: PanelTargetLease,
    displaySnapshot?: ForkDisplaySnapshot,
  ): Promise<ThreadResumeActivation | null> {
    if (this.isStaleResume(attempt, panelTarget)) return null;
    const finish = () => {
      if (this.host.sessionActor.getSnapshot().context.resumeAttempt?.id === attempt.id)
        this.host.sessionActor.send({ type: "resume.finished", id: attempt.id });
    };
    const adopted = await this.resume(attempt, panelTarget, displaySnapshot);
    if (!adopted) {
      finish();
      return null;
    }
    let hydration: Promise<boolean> | undefined;
    return { hydrate: () => (hydration ??= adopted.hydrate().finally(finish)) };
  }

  private async resume(
    resume: LoadingResume,
    initialPanelTarget: PanelTargetLease,
    displaySnapshot?: ForkDisplaySnapshot,
  ): Promise<ThreadResumeActivation | null> {
    const { threadId } = resume;
    this.host.history.invalidate();

    try {
      if (!(await this.host.ensureConnected())) return null;
      if (this.isStaleResume(resume, initialPanelTarget)) return null;
      return await this.host.withThreadActivation(threadId, async () => {
        if (this.isStaleResume(resume, initialPanelTarget)) return null;
        const adopted: { value: { snapshot: ThreadResumeSnapshot; panelTarget: ActiveThreadTarget } | null } = { value: null };
        await this.host.effects.resumeThread(threadId, (snapshot) => {
          this.host.recordResumedThread(snapshot.activation.thread);
          if (this.isStaleResume(resume, initialPanelTarget)) return;
          if (!canSwitchToThread(this.host.sessionActor.getSnapshot(), resume.threadId)) return;
          const panelTarget = this.applyResumedThread(snapshot, initialPanelTarget, resume.id, displaySnapshot);
          if (panelTarget) {
            adopted.value = { snapshot, panelTarget };
          }
        });
        const adoption = adopted.value;
        if (!adoption) return null;
        const { snapshot, panelTarget } = adoption;
        return { hydrate: () => this.hydrateResumedThread(snapshot, resume, panelTarget, displaySnapshot) };
      });
    } catch (error) {
      if (this.isStaleResume(resume, initialPanelTarget)) return null;
      this.host.addSystemMessage(errorMessage(error));
      return null;
    }
  }

  private async hydrateResumedThread(
    response: ThreadResumeSnapshot,
    resume: LoadingResume,
    panelTarget: ActiveThreadTarget,
    displaySnapshot?: ForkDisplaySnapshot,
  ): Promise<boolean> {
    try {
      if (!this.adoptionIsCurrent(resume, panelTarget)) return false;
      this.recoverResumedThreadTokenUsage(response.activation.thread.id, response.rolloutPath, resume, panelTarget);
      if (response.initialHistoryPage) {
        this.host.history.showLatestPageAtBottom();
      } else {
        await this.host.history.loadLatest(response.activation.thread.id, displaySnapshot?.items);
      }
      if (!this.adoptionIsCurrent(resume, panelTarget)) return false;
      const state = this.host.sessionActor.getSnapshot();
      const renderFallbackMessage = threadStreamIsEmpty(state.context.threadStream);
      if (renderFallbackMessage) {
        this.host.addSystemMessage(`Resumed thread ${response.activation.thread.id}`);
      }
      return true;
    } catch (error) {
      if (!this.adoptionIsCurrent(resume, panelTarget)) return false;
      this.host.addSystemMessage(errorMessage(error));
      return false;
    }
  }

  private applyResumedThread(
    response: ThreadResumeSnapshot,
    previous: PanelTargetLease,
    resumeId: symbol,
    displaySnapshot?: ForkDisplaySnapshot,
  ): ActiveThreadTarget | null {
    const target = resumedTarget(previous, response.activation.thread.id);
    this.host.sessionActor.send(
      resumedThreadAction({
        response: response.activation,
        resumeId,
        expectedPanelTargetRevision: previous.revision,
        ...(displaySnapshot ? { items: displaySnapshot.items, turnDiffs: displaySnapshot.turnDiffs } : {}),
        initialHistoryPage: response.initialHistoryPage,
        activeTurnId: response.activeTurnId,
      }),
    );
    const adopted = this.host.sessionActor.getSnapshot();
    if (adopted.context.resumeAttempt?.id !== resumeId || !activeThreadTargetIsCurrent(adopted, target)) return null;
    this.host.resetThreadTurnPresence((response.initialHistoryPage?.turns.length ?? 0) > 0);
    this.host.notifyActiveThreadIdentityChanged();
    return target;
  }

  private recoverResumedThreadTokenUsage(
    threadId: string,
    path: string | null,
    resume: LoadingResume,
    panelTarget: ActiveThreadTarget,
  ): void {
    if (!path || !this.host.recoverTokenUsageFromRollout) return;
    void this.host
      .recoverTokenUsageFromRollout(path)
      .then((tokenUsage) => {
        if (!tokenUsage || !this.adoptionIsCurrent(resume, panelTarget)) return;
        const state = this.host.sessionActor.getSnapshot();
        const activeThread = activeThreadState(state);
        if (!activeThread || activeThread.id !== threadId || activeThread.tokenUsage !== null) return;
        this.host.sessionActor.send({ type: "active-thread.token-usage-set", tokenUsage });
      })
      .catch(() => undefined);
  }

  private adoptionIsCurrent(resume: LoadingResume, target: ActiveThreadTarget): boolean {
    return (
      this.host.sessionActor.getSnapshot().context.resumeAttempt?.id === resume.id &&
      !this.host.closing() &&
      activeThreadTargetIsCurrent(this.host.sessionActor.getSnapshot(), target)
    );
  }

  private isStaleResume(resume: LoadingResume, panelTarget: PanelTargetLease): boolean {
    return (
      this.host.sessionActor.getSnapshot().context.resumeAttempt?.id !== resume.id ||
      this.host.closing() ||
      !panelTargetLeaseIsCurrent(this.host.sessionActor.getSnapshot(), panelTarget)
    );
  }
}
