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
  type PanelTargetLease,
  panelTargetLeaseIsCurrent,
  type ResumeAttempt,
  resumedTarget,
} from "../state/model";
import { threadStreamIsEmpty } from "../state/thread-stream";
import type { ForkDisplaySnapshot } from "./fork-display-snapshot";
import type { HistoryController } from "./history-controller";

export interface ThreadResumeSnapshot {
  activation: ThreadActivationSnapshot;
  rolloutPath: string | null;
  initialHistoryPage: ThreadHistoryPage | null;
}

export interface ThreadResumeEffects {
  resumeThread(threadId: string, adopt: (snapshot: ThreadResumeSnapshot) => void): Promise<void>;
}

interface AdoptedThread {
  snapshot: ThreadResumeSnapshot;
  target: ActiveThreadTarget;
}

export interface ThreadActivationHost {
  sessionActor: ChatSessionActor;
  history: HistoryController;
  effects: ThreadResumeEffects;
  ensureConnected: () => Promise<boolean>;
  withThreadActivation<T>(threadId: string, operation: (publish: (thread: Thread) => Thread | null) => Promise<T>): Promise<T>;
  closing: () => boolean;
  notifyActiveThreadIdentityChanged: () => void;
  addSystemMessage: (text: string) => void;
  recoverTokenUsageFromRollout?: (path: string) => Promise<ThreadTokenUsage | null>;
}

export class ThreadActivation {
  constructor(private readonly host: ThreadActivationHost) {}

  async activate(requestedThreadId?: string, displaySnapshot?: ForkDisplaySnapshot): Promise<boolean> {
    const state = this.host.sessionActor.getSnapshot();
    const threadId = requestedThreadId ?? awaitingResumeThreadState(state)?.threadId;
    if (!threadId) return false;
    const intent = requestedThreadId === undefined ? "focus" : "select";
    const panelTarget = capturePanelTargetLease(state);
    const attempt: ResumeAttempt = { id: Symbol(threadId), threadId };
    const receipt = sessionReply<boolean | "blocked" | Promise<boolean>>(false);
    this.host.sessionActor.send({
      type: "resume.requested",
      intent,
      revision: panelTarget.revision,
      attempt: {
        ...attempt,
        open: async (signal) => {
          try {
            if (!(await this.host.ensureConnected()) || signal.aborted) return false;
            return await this.resume(attempt, panelTarget, signal, displaySnapshot);
          } catch (error) {
            if (!signal.aborted) this.host.addSystemMessage(errorMessage(error));
            return false;
          }
        },
        reply: receipt.resolve,
      },
    });
    return receipt.afterDispatch((result) => {
      if (result !== "blocked") return result;
      if (!this.host.closing() && panelTargetLeaseIsCurrent(this.host.sessionActor.getSnapshot(), panelTarget)) {
        this.host.addSystemMessage("Finish or interrupt the current turn before switching threads.");
      }
      return false;
    });
  }

  async ensureRestoredThreadLoaded(displaySnapshot?: ForkDisplaySnapshot): Promise<boolean> {
    const restored = awaitingResumeThreadState(this.host.sessionActor.getSnapshot());
    return restored ? this.activate(restored.threadId, displaySnapshot) : true;
  }

  private async resume(
    resume: ResumeAttempt,
    initialPanelTarget: PanelTargetLease,
    signal: AbortSignal,
    displaySnapshot?: ForkDisplaySnapshot,
  ): Promise<boolean> {
    const { threadId } = resume;
    const adopted = await this.host.withThreadActivation(threadId, async (publish): Promise<AdoptedThread | null> => {
      if (signal.aborted || this.host.closing()) return null;
      let result: AdoptedThread | null = null;
      await this.host.effects.resumeThread(threadId, (snapshot) => {
        const thread = publish(snapshot.activation.thread);
        if (!thread || signal.aborted || this.host.closing()) return;
        const target = this.applyResumedThread(thread, snapshot, initialPanelTarget, resume.id, displaySnapshot);
        if (target) result = { snapshot, target };
      });
      return result;
    });
    return adopted ? this.hydrateResumedThread(adopted.snapshot, resume, adopted.target, displaySnapshot) : false;
  }

  private async hydrateResumedThread(
    response: ThreadResumeSnapshot,
    resume: ResumeAttempt,
    panelTarget: ActiveThreadTarget,
    displaySnapshot?: ForkDisplaySnapshot,
  ): Promise<boolean> {
    if (!this.adoptionIsCurrent(resume.id, panelTarget)) return false;
    this.recoverResumedThreadTokenUsage(response.activation.thread.id, response.rolloutPath, resume, panelTarget);
    if (response.initialHistoryPage) {
      this.host.history.showLatestPageAtBottom();
    } else {
      await this.host.history.loadLatest(response.activation.thread.id, displaySnapshot ? "restore" : "refresh");
    }
    if (!this.adoptionIsCurrent(resume.id, panelTarget)) return false;
    const state = this.host.sessionActor.getSnapshot();
    const renderFallbackMessage = threadStreamIsEmpty(state.context.threadStream);
    if (renderFallbackMessage) {
      this.host.addSystemMessage(`Resumed thread ${response.activation.thread.id}`);
    }
    return true;
  }

  private applyResumedThread(
    thread: Thread,
    response: ThreadResumeSnapshot,
    previous: PanelTargetLease,
    resumeId: symbol,
    displaySnapshot?: ForkDisplaySnapshot,
  ): ActiveThreadTarget | null {
    const target = resumedTarget(previous, thread.id);
    this.host.sessionActor.send({
      type: "active-thread.resumed",
      ...response.activation,
      thread,
      resumeId,
      expectedPanelTargetRevision: previous.revision,
      ...(displaySnapshot ? { history: displaySnapshot.history } : {}),
      initialHistoryPage: response.initialHistoryPage,
      activeTurnId: response.initialHistoryPage?.activeTurnId ?? null,
    });
    if (!this.adoptionIsCurrent(resumeId, target)) return null;
    this.host.notifyActiveThreadIdentityChanged();
    return target;
  }

  private recoverResumedThreadTokenUsage(
    threadId: string,
    path: string | null,
    resume: ResumeAttempt,
    panelTarget: ActiveThreadTarget,
  ): void {
    if (!path || !this.host.recoverTokenUsageFromRollout) return;
    void this.host
      .recoverTokenUsageFromRollout(path)
      .then((tokenUsage) => {
        if (!tokenUsage || !this.adoptionIsCurrent(resume.id, panelTarget)) return;
        const state = this.host.sessionActor.getSnapshot();
        const activeThread = activeThreadState(state);
        if (!activeThread || activeThread.id !== threadId || activeThread.tokenUsage !== null) return;
        this.host.sessionActor.send({ type: "active-thread.token-usage-set", tokenUsage });
      })
      .catch(() => undefined);
  }

  private adoptionIsCurrent(resumeId: symbol, target: ActiveThreadTarget): boolean {
    const state = this.host.sessionActor.getSnapshot();
    return state.context.resumeAttempt?.id === resumeId && !this.host.closing() && activeThreadTargetIsCurrent(state, target);
  }
}
