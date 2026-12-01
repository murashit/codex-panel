import type { ThreadTokenUsage } from "../../../../domain/runtime/usage";
import { errorMessage } from "../../../../domain/text/error-message";
import type { Thread, ThreadActivationSnapshot } from "../../../../domain/threads/model";
import type { ThreadHistoryPage } from "../../domain/thread-stream/history";
import { type ChatSessionActor, sessionReply } from "../state/actor";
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
} from "../state/model";
import { threadStreamIsEmpty } from "../state/thread-stream";
import type { ForkDisplaySnapshot } from "./fork-display-snapshot";
import type { HistoryController } from "./history-controller";
import { canSwitchToThread } from "./thread-switching";

export interface ThreadResumeSnapshot {
  activation: ThreadActivationSnapshot;
  rolloutPath: string | null;
  initialHistoryPage: ThreadHistoryPage | null;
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

  async activate(requestedThreadId?: string, displaySnapshot?: ForkDisplaySnapshot): Promise<boolean> {
    const state = this.host.sessionActor.getSnapshot();
    const threadId = requestedThreadId ?? awaitingResumeThreadState(state)?.threadId;
    if (!threadId) return false;
    const intent = requestedThreadId === undefined ? "focus" : "select";
    const panelTarget = capturePanelTargetLease(state);
    let complete!: (result: Promise<boolean>) => void;
    const result = new Promise<boolean>((resolve) => {
      complete = resolve;
    });
    const attempt: LoadingResume = { id: Symbol(threadId), threadId, phase: "loading", result };
    const owner = sessionReply<LoadingResume | "current" | null>(null);
    this.host.sessionActor.send({ type: "resume.requested", intent, attempt, revision: panelTarget.revision, reply: owner.resolve });
    return owner.afterDispatch((selected) => {
      if (selected === "current") return true;
      if (
        !selected &&
        !this.host.closing() &&
        panelTargetLeaseIsCurrent(this.host.sessionActor.getSnapshot(), panelTarget) &&
        !canSwitchToThread(this.host.sessionActor.getSnapshot(), threadId)
      ) {
        this.host.addSystemMessage("Finish or interrupt the current turn before switching threads.");
      }
      if (selected !== attempt) return selected?.result ?? false;
      complete(this.resume(attempt, panelTarget, displaySnapshot));
      return result;
    });
  }

  async ensureRestoredThreadLoaded(displaySnapshot?: ForkDisplaySnapshot): Promise<boolean> {
    const restored = awaitingResumeThreadState(this.host.sessionActor.getSnapshot());
    return restored ? this.activate(restored.threadId, displaySnapshot) : true;
  }

  private async resume(
    resume: LoadingResume,
    initialPanelTarget: PanelTargetLease,
    displaySnapshot?: ForkDisplaySnapshot,
  ): Promise<boolean> {
    const { threadId } = resume;
    if (this.isStaleResume(resume, initialPanelTarget)) return false;
    this.host.history.invalidate();
    try {
      if (!(await this.host.ensureConnected()) || this.isStaleResume(resume, initialPanelTarget)) return false;
      const adopted = await this.host.withThreadActivation(
        threadId,
        async (): Promise<{
          snapshot: ThreadResumeSnapshot;
          target: ActiveThreadTarget;
        } | null> => {
          if (this.isStaleResume(resume, initialPanelTarget)) return null;
          let result = null;
          await this.host.effects.resumeThread(threadId, (snapshot) => {
            this.host.recordResumedThread(snapshot.activation.thread);
            if (this.isStaleResume(resume, initialPanelTarget) || !canSwitchToThread(this.host.sessionActor.getSnapshot(), threadId))
              return;
            const target = this.applyResumedThread(snapshot, initialPanelTarget, resume.id, displaySnapshot);
            if (target) result = { snapshot, target };
          });
          return result;
        },
      );
      return adopted ? await this.hydrateResumedThread(adopted.snapshot, resume, adopted.target, displaySnapshot) : false;
    } catch (error) {
      if (!this.isStaleResume(resume, initialPanelTarget)) this.host.addSystemMessage(errorMessage(error));
      return false;
    } finally {
      if (this.host.sessionActor.getSnapshot().context.resumeAttempt?.id === resume.id) {
        this.host.sessionActor.send({ type: "resume.finished", id: resume.id });
      }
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
    this.host.sessionActor.send({
      type: "active-thread.resumed",
      ...response.activation,
      resumeId,
      expectedPanelTargetRevision: previous.revision,
      ...(displaySnapshot ? { items: displaySnapshot.items, turnDiffs: displaySnapshot.turnDiffs } : {}),
      initialHistoryPage: response.initialHistoryPage,
      activeTurnId: response.initialHistoryPage?.activeTurnId ?? null,
    });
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
