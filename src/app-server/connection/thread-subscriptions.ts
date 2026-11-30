import { type ActorRefFrom, createActor, emit, fromPromise, not, raise, setup, stateIn, waitFor } from "xstate";
import { errorMessage } from "../../domain/text/error-message";
import type { ThreadSubscriptionInterest } from "../../domain/threads/model";
import type { AppServerClient } from "./client";
import { StaleConnectionError } from "./connection-manager";

function subscriptionMachine(client: AppServerClient, threadId: string, reportFailure: (error: unknown) => void) {
  const types: {
    events?: { type: "observe" | "record" | "require" | "release" | "resumed" | "released" };
    emitted?: { type: "updated"; success: boolean };
  } = {};
  return setup({
    types,
    guards: { acknowledged: stateIn({ interest: "acknowledged" }), absent: stateIn({ interest: "absent" }) },
    actors: {
      update: fromPromise<{ type: "resumed" | "released" }, boolean>(async ({ input: subscribe }) => {
        if (subscribe) {
          await client.request("thread/resume", { threadId, excludeTurns: true });
          return { type: "resumed" };
        }
        await client.request("thread/unsubscribe", { threadId }, { timeoutMs: 5000 });
        return { type: "released" };
      }),
    },
  }).createMachine({
    type: "parallel",
    states: {
      interest: {
        initial: "absent",
        on: { record: ".acknowledged", resumed: ".acknowledged", released: ".absent" },
        states: {
          absent: { on: { observe: "upstream" } },
          upstream: {},
          acknowledged: {},
        },
      },
      rpc: {
        initial: "idle",
        states: {
          idle: {
            on: { require: { target: "updating", guard: not("acknowledged") }, release: { target: "updating", guard: not("absent") } },
          },
          updating: {
            invoke: {
              src: "update",
              input: ({ event }) => event.type === "require",
              onDone: { target: "idle", actions: [raise(({ event }) => event.output), emit({ type: "updated", success: true })] },
              onError: {
                target: "idle",
                actions: [
                  ({ event }) => {
                    reportFailure(event.error);
                  },
                  emit({ type: "updated", success: false }),
                ],
              },
            },
          },
        },
      },
    },
  });
}

/** Thread subscriptions belong to the shared connection, not the panel that resumed them. */
export class ThreadSubscriptions {
  private readonly tracked = new Map<string, ActorRefFrom<ReturnType<typeof subscriptionMachine>>>();
  private readonly activations = new Map<string | null, number>();
  private generation = 0;

  constructor(
    private readonly currentClient: () => AppServerClient | null,
    private readonly requiredThreads: () => readonly ThreadSubscriptionInterest[],
    private readonly reportFailure: (message: string) => void,
  ) {}

  private tracker(threadId: string, client: AppServerClient) {
    const existing = this.tracked.get(threadId);
    if (existing) return existing;
    const actor = createActor(
      subscriptionMachine(client, threadId, (error) => {
        if (client === this.currentClient()) this.reportFailure(`Could not update thread subscription ${threadId}: ${errorMessage(error)}`);
      }),
    ).start();
    this.tracked.set(threadId, actor);
    actor.on("updated", ({ success }) => {
      if (this.tracked.get(threadId) !== actor || client !== this.currentClient()) return;
      if (actor.getSnapshot().matches({ interest: "absent", rpc: "idle" })) {
        this.tracked.delete(threadId);
        actor.stop();
      }
      if (success) this.reconcile();
    });
    return actor;
  }

  record(threadId: string, client: AppServerClient): void {
    if (client !== this.currentClient()) return;
    this.tracker(threadId, client).send({ type: "record" });
  }

  reconcile(): void {
    const client = this.currentClient();
    if (!client) return;
    const required = new Map<string, boolean>();
    for (const interest of this.requiredThreads()) {
      required.set(interest.threadId, interest.canResume || required.get(interest.threadId) === true);
    }
    for (const threadId of new Set([...this.tracked.keys(), ...required.keys()])) {
      const subscribe = required.has(threadId);
      if (this.activations.has(threadId) || (!subscribe && this.activations.has(null))) continue;
      this.tracker(threadId, client).send({ type: subscribe ? (required.get(threadId) ? "require" : "observe") : "release" });
    }
  }

  async activate<T>(threadId: string | null, operation: () => Promise<T>): Promise<T> {
    const generation = this.generation;
    this.activations.set(threadId, (this.activations.get(threadId) ?? 0) + 1);
    try {
      const actor = threadId === null ? undefined : this.tracked.get(threadId);
      if (actor && !actor.getSnapshot().matches({ rpc: "idle" })) {
        try {
          await waitFor(actor, (state) => state.matches({ rpc: "idle" }));
        } catch (error) {
          if (generation === this.generation) throw error;
        }
      }
      if (generation !== this.generation) throw new StaleConnectionError();
      return await operation();
    } finally {
      if (generation === this.generation) {
        const remaining = (this.activations.get(threadId) ?? 1) - 1;
        if (remaining > 0) this.activations.set(threadId, remaining);
        else this.activations.delete(threadId);
        this.reconcile();
      }
    }
  }

  reset(): void {
    this.generation += 1;
    for (const tracker of this.tracked.values()) tracker.stop();
    this.tracked.clear();
    this.activations.clear();
  }
}
