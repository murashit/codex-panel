import { errorMessage } from "../../../../domain/text/error-message";
import type { ThreadHistoryPage } from "../../domain/thread-stream/history";
import type { ThreadStreamItem } from "../../domain/thread-stream/items";
import type { ChatSessionActor } from "../state/actor";
import {
  activeThreadId,
  type ChatSessionSnapshot,
  capturePanelTargetLease,
  forkDraft,
  type PanelTargetLease,
  panelTargetLeaseIsCurrent,
} from "../state/model";

export interface ThreadHistorySource {
  readHistoryPage(threadId: string, cursor: string | null, limit: number): Promise<ThreadHistoryPage | null>;
}

export interface HistoryControllerHost {
  sessionActor: ChatSessionActor;
  source: ThreadHistorySource;
  addSystemMessage: (text: string) => void;
  showLatestPageAtBottom: () => void;
  setThreadTurnPresence: (hadTurns: boolean) => void;
}

interface ActiveThreadHistoryLoad {
  readonly threadId: string;
  readonly panelTarget: PanelTargetLease;
}

export class HistoryController {
  private activeLoad: ActiveThreadHistoryLoad | null = null;

  constructor(private readonly host: HistoryControllerHost) {}

  private get state(): ChatSessionSnapshot {
    return this.host.sessionActor.getSnapshot();
  }

  invalidate(): void {
    this.activeLoad = null;
    this.host.sessionActor.send({ type: "thread-stream.history-loading-set", loading: false });
  }

  loadLatest(threadId = activeThreadId(this.state), displayItems: readonly ThreadStreamItem[] = []): Promise<void> {
    if (!threadId || threadId !== activeThreadId(this.state)) return Promise.resolve();
    return this.loadPage(threadId, null, displayItems);
  }

  showLatestPageAtBottom(): void {
    this.host.showLatestPageAtBottom();
  }

  loadOlder(): Promise<void> {
    const state = this.state;
    const threadId = historySourceThreadId(state);
    if (!threadId || !state.context.threadStream.historyCursor || state.context.threadStream.loadingHistory) return Promise.resolve();
    return this.loadPage(threadId, state.context.threadStream.historyCursor, state.context.threadStream.stableItems);
  }

  private async loadPage(threadId: string, cursor: string | null, displayItems: readonly ThreadStreamItem[]): Promise<void> {
    const state = this.state;
    const stableItemsAtStart = state.context.threadStream.stableItems;
    const load = { threadId, panelTarget: capturePanelTargetLease(state) };
    this.activeLoad = load;
    this.host.sessionActor.send({ type: "thread-stream.history-loading-set", loading: true });
    try {
      const page = await this.host.source.readHistoryPage(threadId, cursor, 20);
      if (!page || !this.isCurrent(load)) return;
      if (cursor === null) {
        if (page.turns.length > 0) this.host.setThreadTurnPresence(true);
        this.showLatestPageAtBottom();
      }
      this.host.sessionActor.send({ type: "thread-stream.history-loaded", page, stableItemsAtStart, displayItems, older: cursor !== null });
    } catch (error) {
      if (this.isCurrent(load)) this.host.addSystemMessage(errorMessage(error));
    } finally {
      if (this.isCurrent(load)) this.invalidate();
    }
  }

  private isCurrent(load: ActiveThreadHistoryLoad): boolean {
    return (
      this.activeLoad === load &&
      panelTargetLeaseIsCurrent(this.state, load.panelTarget) &&
      historySourceThreadId(this.state) === load.threadId
    );
  }
}

function historySourceThreadId(state: ChatSessionSnapshot): string | null {
  const draft = forkDraft(state);
  return draft ? (draft.kind === "persistent" ? draft.sourceThreadId : null) : activeThreadId(state);
}
