import type { ThreadFact } from "../../../domain/threads/facts";
import type { Thread } from "../../../domain/threads/model";
import type { AppServerQueryScope } from "../query-scope";

export class PendingReplacement {
  private attachedId: string | null = null;
  private closed = false;
  private readonly facts: ThreadFact[] = [];
  identifying?: Promise<void>;
  private identified?: () => void;

  constructor(
    readonly sourceThreadId: string,
    public source: Thread | undefined,
    mode: "create" | "retry",
    scope: AppServerQueryScope,
  ) {
    if (mode === "create") {
      this.identifying = new Promise<void>((resolve) => {
        this.identified = scope.trackObserver(() => {
          delete this.identifying;
          resolve();
        });
      });
    }
  }

  get childId() {
    return this.attachedId;
  }
  get finished() {
    return this.closed;
  }

  defer(fact: ThreadFact) {
    if (this.finished) return false;
    this.facts.push(fact);
    return true;
  }

  attach(thread: Thread, alreadyReserved: boolean) {
    if (this.finished) throw new Error("The replacement publication has already finished.");
    if (this.attachedId !== null) throw new Error("A replacement thread is already attached.");
    if (alreadyReserved) throw new Error("A replacement publication is already in progress for this thread.");
    this.attachedId = thread.id;
    this.facts.unshift({ type: "thread-upserted", thread });
    this.identified?.();
  }

  get sourceRemovalRecorded() {
    return this.facts.some(
      (fact) => (fact.type === "thread-archived" || fact.type === "thread-deleted") && fact.threadId === this.sourceThreadId,
    );
  }

  finish() {
    // Observers can reenter while the catalog publishes this batch.
    this.closed = true;
    this.identified?.();
    return this.facts;
  }
}
