import { errorMessage } from "../../../../domain/text/error-message";
import type { HistoryReadMode, ThreadHistoryPage } from "../../domain/thread-stream/history";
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
}

export class HistoryController {
  constructor(private readonly host: HistoryControllerHost) {}

  private get state() {
    return this.host.sessionActor.getSnapshot();
  }

  loadLatest(threadId = activeThreadId(this.state), mode: "refresh" | "restore" = "refresh"): Promise<void> {
    if (!threadId) return Promise.resolve();
    return this.loadPage(threadId, null, mode);
  }

  showLatestPageAtBottom(): void {
    this.host.showLatestPageAtBottom();
  }

  loadOlder(): Promise<void> {
    const state = this.state;
    const threadId = historySourceThreadId(state.context);
    if (!threadId || !state.context.threadStream.historyCursor) return Promise.resolve();
    return this.loadPage(threadId, state.context.threadStream.historyCursor, "older");
  }

  private loadPage(threadId: string, cursor: string | null, mode: HistoryReadMode): Promise<void> {
    const state = this.state;
    const historyAtStart = state.context.threadStream.history;
    const receipt = sessionReply<Promise<void> | undefined>(undefined);
    this.host.sessionActor.send({
      type: "history.requested",
      request: {
        threadId,
        revision: state.context.panelTargetRevision,
        cursor,
        read: async () => {
          const page = await this.host.source.readHistoryPage(threadId, cursor, 20);
          return page && { page, historyAtStart, mode };
        },
        published: () => {
          if (cursor === null) this.showLatestPageAtBottom();
        },
        failed: (error) => {
          this.host.addSystemMessage(errorMessage(error));
        },
        started: receipt.resolve,
      },
    });
    return receipt.afterDispatch((result) => result);
  }
}
