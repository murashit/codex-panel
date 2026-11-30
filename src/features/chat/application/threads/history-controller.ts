import { errorMessage } from "../../../../domain/text/error-message";
import type { ThreadHistoryPage } from "../../domain/thread-stream/history";
import type { ThreadStreamItem } from "../../domain/thread-stream/items";
import { type ChatSessionActor, sessionReply } from "../state/actor";
import { activeThreadId, historySourceThreadId } from "../state/model";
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

export class HistoryController {
  constructor(private readonly host: HistoryControllerHost) {}

  private get state() {
    return this.host.sessionActor.getSnapshot();
  }

  invalidate(): void {
    this.host.sessionActor.send({ type: "history.invalidated" });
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
    const threadId = historySourceThreadId(state.context);
    if (!threadId || !state.context.threadStream.historyCursor) return Promise.resolve();
    return this.loadPage(threadId, state.context.threadStream.historyCursor, state.context.threadStream.stableItems);
  }

  private async loadPage(threadId: string, cursor: string | null, displayItems: readonly ThreadStreamItem[]): Promise<void> {
    const state = this.state;
    const stableItemsAtStart = state.context.threadStream.stableItems;
    const request = Symbol(threadId);
    const receipt = sessionReply(false);
    this.host.sessionActor.send({ type: "history.started", request, older: cursor !== null, reply: receipt.resolve });
    await receipt.afterDispatch(async (accepted) => {
      if (!accepted) return;
      const owner = { type: "history.finished", request, threadId, revision: state.context.panelTargetRevision } as const;
      try {
        const page = await this.host.source.readHistoryPage(threadId, cursor, 20);
        this.host.sessionActor.send({
          ...owner,
          result: page && { page, stableItemsAtStart, displayItems, older: cursor !== null },
          onAccepted: () => {
            if (page && cursor === null) {
              if (page.turns.length) this.host.setThreadTurnPresence(true);
              this.showLatestPageAtBottom();
            }
          },
        });
      } catch (error) {
        this.host.sessionActor.send({
          ...owner,
          result: null,
          onAccepted: () => {
            this.host.addSystemMessage(errorMessage(error));
          },
        });
      }
    });
  }
}
