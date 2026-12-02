import { assign, initialTransition, setup, transition } from "xstate";
import type { ThreadFact } from "../../domain/threads/facts";
import type { Thread } from "../../domain/threads/model";
import type { AppServerQueryScope } from "./query-scope";

const publication = setup<{ childId: string | null }, { type: "attach"; thread: Thread } | { type: "finish" }>({}).createMachine({
  initial: "unattached",
  context: { childId: null },
  states: {
    unattached: {
      on: { attach: { target: "attached", actions: assign({ childId: ({ event }) => event.thread.id }) }, finish: "finished" },
    },
    attached: { on: { finish: "finished" } },
    finished: { type: "final" },
  },
});

export class PendingReplacement {
  private state = initialTransition(publication)[0];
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
    return this.state.context.childId;
  }
  get finished() {
    return this.state.status === "done";
  }

  defer(fact: ThreadFact) {
    if (this.finished) return false;
    this.facts.push(fact);
    return true;
  }

  attach(thread: Thread, alreadyReserved: boolean) {
    const event = { type: "attach" as const, thread };
    if (!this.state.can(event))
      throw new Error(this.finished ? "The replacement publication has already finished." : "A replacement thread is already attached.");
    if (alreadyReserved) throw new Error("A replacement publication is already in progress for this thread.");
    this.state = transition(publication, this.state, event)[0];
    this.facts.unshift({ type: "thread-upserted", thread });
    this.identified?.();
  }

  finish(sourceArchived: boolean) {
    if (this.finished) return null;
    // Observers can reenter while the catalog publishes this batch.
    this.state = transition(publication, this.state, { type: "finish" })[0];
    this.identified?.();
    if (
      sourceArchived &&
      !this.facts.some(
        (fact) => (fact.type === "thread-archived" || fact.type === "thread-deleted") && fact.threadId === this.sourceThreadId,
      )
    ) {
      this.facts.push({ type: "thread-archived", threadId: this.sourceThreadId });
    }
    return this.facts;
  }
}
