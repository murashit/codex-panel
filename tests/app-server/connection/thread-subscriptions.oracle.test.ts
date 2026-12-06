import { differs, oracleProperty, pass } from "@tanstack/oracles";
import type { AppServerClient } from "../../../src/app-server/connection/client";
import { StaleConnectionError } from "../../../src/app-server/connection/connection-manager";
import { ThreadSubscriptions } from "../../../src/app-server/connection/thread-subscriptions";
import { type Deferred, deferred } from "../../support/async";

import { type Event, events, type History, handoffs, owedSubscriptions } from "./thread-subscriptions.model";

interface PendingUpdate {
  epoch: number;
  threadId: string;
  method: string;
  reply: Deferred<unknown>;
  attached: Set<string>;
  settled: boolean;
}

interface Activation {
  epoch: number;
  threadId: string | null;
  gate: Deferred<void>;
  entered: boolean;
  finished: boolean;
  done: Promise<void>;
}

oracleProperty({
  id: "subscriptions.convergence",
  owns: ["src/app-server/connection/thread-subscriptions.ts"],
  law: {
    statement:
      "Serialize subscription updates across activation and reset. Successful replies converge to current panel demand without extra RPCs.",
    authority: "Thread subscription interleavings and six two-panel handoffs in the merged subscription contract.",
    limits: "Two panels, two thread IDs, at most 60 generated events, upstream-only interest permits either attachment state.",
  },
  histories: {
    arbitrary: events,
    runs: 200,
    fixedSeeds: [20261206],
    fixed: [
      ...handoffs,
      ...handoffs.map(({ name, history }) => ({
        name: `${name} with reconciliation`,
        history: history.flatMap((event): Event[] => [event, { kind: "reconcile" }]),
      })),
      { name: "single resumable owner", history: [{ kind: "interest", panel: 0, thread: "b", mode: "resume" }] },
    ],
  },
  model: owedSubscriptions,
  async driver(history: History, observe) {
    const fixture = subscriptionInterleavings();
    try {
      for (const event of history) await fixture.apply(event);
      await fixture.converge();
      observe("transport", fixture.observation());
    } finally {
      await fixture.dispose();
    }
  },
  check: (_history, trace, expected) => {
    const result = trace[0]?.value as ReturnType<ReturnType<typeof subscriptionInterleavings>["observation"]> | undefined;
    return (
      differs(
        "trace",
        "transport",
        trace.map((entry) => entry.checkpoint),
        ["transport"],
      ) ??
      differs("protocol", "transport", result?.violations, []) ??
      differs(
        "attachment",
        "demand",
        result?.attached.map((actual, index) => (expected.required[index] === null ? null : actual)),
        expected.required,
      ) ??
      (expected.methods && differs("handoff", "handoff", result?.methods, expected.methods)) ??
      pass
    );
  },
  calibrations: [
    {
      name: "one owner causes two sequential resume requests",
      law: "handoff",
      history: { fixed: "single resumable owner" },
      corrupt: () => [
        { checkpoint: "transport", value: { violations: [], attached: [false, true], methods: [[], ["thread/resume", "thread/resume"]] } },
      ],
    },
    {
      name: "resumable owner lost its subscription",
      law: "demand",
      history: { fixed: "release-first / claim-second / resume-reply" },
      corrupt: () => [{ checkpoint: "transport", value: { violations: [], attached: [false, false], methods: [] } }],
    },
    {
      name: "handoff lost the release between panel owners",
      law: "handoff",
      history: { fixed: "release-first / resume-reply / claim-second with reconciliation" },
      corrupt: () => [{ checkpoint: "transport", value: { violations: [], attached: [true, false], methods: [["thread/resume"], []] } }],
    },
  ],
});

function subscriptionInterleavings() {
  let epoch = 0;
  const panels = [new Map<string, boolean>(), new Map<string, boolean>()];
  const updates: PendingUpdate[] = [];
  const activations: Activation[] = [];
  const violations: string[] = [];
  const failures: string[] = [];
  const clients: AppServerClient[] = [];
  let attached = new Set<string>();
  const required = () => panels.flatMap((panel) => [...panel].map(([threadId, canResume]) => ({ threadId, canResume })));
  const activeScopes = () => activations.filter((activation) => activation.epoch === epoch && !activation.finished);

  function createClient(): AppServerClient {
    const clientEpoch = epoch;
    const clientAttached = attached;
    // Only the transport boundary is doubled. Replies stay pending until a generated
    // event selects one, including replies from clients retired by a reset.
    const client = {
      request: (method: string, { threadId }: { threadId: string }) => {
        if (clientEpoch !== epoch) violations.push("retired client issued an update");
        if (updates.some((update) => update.epoch === clientEpoch && update.threadId === threadId && !update.settled)) {
          violations.push("overlapping updates for one client and thread");
        }
        const scopes = activeScopes();
        if (scopes.some((scope) => scope.threadId === threadId)) violations.push("update during same-thread activation");
        if (method === "thread/unsubscribe") {
          if (scopes.some((scope) => scope.threadId === null)) violations.push("release during creation");
          if (required().some((interest) => interest.threadId === threadId)) violations.push("release despite current demand");
        } else if (!required().some((interest) => interest.threadId === threadId && interest.canResume)) {
          violations.push("resume without resumable demand");
        }
        const reply = deferred<unknown>();
        updates.push({ epoch: clientEpoch, threadId, method, reply, attached: clientAttached, settled: false });
        return reply.promise;
      },
    } as unknown as AppServerClient;
    clients.push(client);
    return client;
  }

  let client = createClient();
  const subscriptions = new ThreadSubscriptions(
    () => client,
    required,
    (message) => failures.push(message),
  );
  const waitForNextEventLoopTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

  async function complete(update: PendingUpdate, success: boolean): Promise<void> {
    update.settled = true;
    const failuresBefore = failures.length;
    if (success) {
      if (update.method === "thread/resume") update.attached.add(update.threadId);
      else update.attached.delete(update.threadId);
      update.reply.resolve({});
    } else update.reply.reject(new Error("generated transport failure"));
    await waitForNextEventLoopTurn();
    if (failures.length - failuresBefore !== Number(!success && update.epoch === epoch))
      violations.push("incorrect transport failure count");
  }

  function beginActivation(threadId: string | null): void {
    const activation: Activation = { epoch, threadId, gate: deferred<void>(), entered: false, finished: false, done: Promise.resolve() };
    activations.push(activation);
    activation.done = subscriptions
      .activate(threadId, () => {
        activation.entered = true;
        if (activation.epoch !== epoch) violations.push("retired activation entered its callback");
        if (updates.some((update) => update.epoch === epoch && update.threadId === threadId && !update.settled)) {
          violations.push("activation overtook a preceding update");
        }
        return activation.gate.promise;
      })
      .then(
        () => {
          activation.finished = true;
          if (!activation.entered) violations.push("activation succeeded without running its operation");
        },
        (error: unknown) => {
          activation.finished = true;
          if (!(error instanceof StaleConnectionError) || activation.epoch === epoch) violations.push("unexpected activation failure");
        },
      );
  }

  function finish(activation: Activation): void {
    activation.finished = true;
    activation.gate.resolve();
  }

  return {
    observation: () => ({
      methods: ["a", "b"].map((id) => updates.filter((update) => update.threadId === id).map((update) => update.method)),
      attached: ["a", "b"].map((thread) => attached.has(thread)),
      violations,
    }),
    async apply(event: Event): Promise<void> {
      switch (event.kind) {
        case "interest": {
          const panel = panels[event.panel];
          if (!panel) throw new Error("Unknown panel");
          if (event.mode === "none") panel.delete(event.thread);
          else panel.set(event.thread, event.mode === "resume");
          subscriptions.reconcile();
          break;
        }
        case "complete": {
          const pending = updates.filter((update) => !update.settled);
          const update = pending[event.slot % pending.length];
          if (update) await complete(update, event.success);
          break;
        }
        case "activate":
          beginActivation(event.thread);
          break;
        case "finish": {
          const pending = activations.filter((activation) => !activation.finished);
          const activation = pending[event.slot % pending.length];
          if (activation) finish(activation);
          break;
        }
        case "record": {
          const source = event.retired ? clients.at(-2) : client;
          if (source) {
            // Reconcile first so a legitimate retry cannot be mistaken for work
            // introduced by an attachment from a retired client.
            subscriptions.reconcile();
            const count = updates.length;
            if (source === client) attached.add(event.thread);
            subscriptions.record(event.thread, source);
            subscriptions.reconcile();
            if (source !== client && updates.length !== count) violations.push("retired attachment issued an update");
          }
          break;
        }
        case "reset":
          subscriptions.reset();
          epoch += 1;
          attached = new Set();
          for (const panel of panels) panel.clear();
          client = createClient();
          break;
        case "reconcile":
          subscriptions.reconcile();
          break;
      }
      await waitForNextEventLoopTurn();
    },
    async converge(): Promise<void> {
      for (const activation of activations) finish(activation);
      await waitForNextEventLoopTurn();
      // Retry earlier failures once. After that, successful replies alone must converge to the final demand.
      subscriptions.reconcile();
      const budget = updates.length + activations.length + 10;
      for (let attempt = 0; attempt < budget; attempt += 1) {
        const pending = updates.find((update) => !update.settled);
        if (!pending) break;
        await complete(pending, true);
      }
      if (updates.some((update) => !update.settled)) {
        violations.push("updates did not settle");
        return;
      }
      await Promise.all(activations.map((activation) => activation.done));
      const count = updates.length;
      subscriptions.reconcile();
      await waitForNextEventLoopTurn();
      if (updates.length !== count) violations.push("settled reconciliation issued another update");
    },
    async dispose(): Promise<void> {
      subscriptions.reset();
      epoch += 1;
      for (const activation of activations) finish(activation);
      for (const update of updates) if (!update.settled) update.reply.resolve({});
      await Promise.all(activations.map((activation) => activation.done));
      await waitForNextEventLoopTurn();
    },
  };
}
