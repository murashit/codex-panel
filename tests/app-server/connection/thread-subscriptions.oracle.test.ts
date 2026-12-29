/**
 * Panel subscription changes serialize across activation and reset. The final subscriptions reflect
 * current demand.
 *
 * ```ts
 * lease.updateThreadSubscriptions([]) // → another panel's requested thread remains subscribed
 * ```
 */
import { setImmediate as nextTask } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { AppServerClient } from "../../../src/app-server/connection/client";
import { StaleConnectionError } from "../../../src/app-server/connection/connection-manager";
import { ThreadSubscriptions } from "../../../src/app-server/connection/thread-subscriptions";
import { panelThreadSubscriptions } from "../../../src/features/chat/application/threads/thread-subscriptions";
import { sessionFixture } from "../../features/chat/support/state";
import { type Deferred, deferred } from "../../support/async";
import { contextFixture, leaseHandlers } from "./context-connection.fixture";
import { definition, type Event, type History, type SubscriptionObservation } from "./thread-subscriptions.model";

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
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/application/threads/thread-subscriptions.ts#panelThreadSubscriptions",
    "src/app-server/connection/thread-subscriptions.ts",
    "src/app-server/connection/context-connection.ts#autoAttachedThreadId",
    "src/app-server/connection/context-connection.ts#AppServerContextConnection.createLease",
    "src/app-server/connection/context-connection.ts#onNotification",
  ],
  async driver(history: History, observe) {
    if (typeof history === "string") {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      vi.stubGlobal("window", globalThis);
      const server = contextFixture();
      const first = server.connection.createLease();
      const second = server.connection.createLease();
      const wireMethods = () =>
        server.transport.sent.flatMap((message) =>
          "method" in message && (message.method === "thread/resume" || message.method === "thread/unsubscribe")
            ? [message.params.threadId === "a" ? message.method : `${message.method} for ${message.params.threadId}`]
            : [],
        );
      const violations: string[] = [];
      try {
        const connecting = first
          .connect(
            leaseHandlers({
              onNotification: () => {
                if (history !== "created without a panel") first.updateThreadSubscriptions([{ threadId: "a", canResume: true }]);
              },
            }),
          )
          .then(
            () => true,
            () => false,
          );
        await vi.runAllTimersAsync();
        if (!(await Promise.race([connecting, Promise.resolve(false)]))) {
          observe("transport", "the first panel could not open a subscription");
          return;
        }
        await second.connect(leaseHandlers());
        if (history === "created without a panel") {
          server.transport.emitLine({ method: "thread/started", params: { thread: { id: "a", ephemeral: false } } });
        } else {
          const item = {
            type: "subAgentActivity",
            kind: history === "child interaction" ? "interacted" : "started",
            agentThreadId: "a",
            agentPath: "/child",
            id: "spawn",
            model: null,
            reasoningEffort: null,
          };
          const params = { threadId: "parent", turnId: "turn", item };
          server.transport.emitLine(
            history === "completed child item"
              ? { method: "item/completed", params: { ...params, completedAtMs: 1 } }
              : { method: "item/started", params: { ...params, startedAtMs: 1 } },
          );
          second.updateThreadSubscriptions(panelThreadSubscriptions(sessionFixture({ activeThread: { id: "a" } })));
          first.disconnect();
          await nextTask();
          if (wireMethods().includes("thread/unsubscribe")) violations.push("released while second panel still subscribed");
        }
        second.disconnect();
        await nextTask();
        const methods = wireMethods();
        observe("transport", { attached: [methods.at(-1) !== "thread/unsubscribe", false], timelines: [methods, []], violations });
      } finally {
        server.connection.dispose();
        vi.unstubAllGlobals();
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
      return;
    }
    const first = history[0];
    const initialAttachments = first?.kind === "interest" && first.mode === "upstream" ? [first.thread] : [];
    const fixture = subscriptionInterleavings(initialAttachments);
    try {
      for (const event of history) await fixture.apply(event);
      await fixture.converge();
      observe("transport", fixture.observation());
    } finally {
      await fixture.dispose();
    }
  },
});

function subscriptionInterleavings(initialAttachments: string[]) {
  let epoch = 0;
  const threads = ["a", "b"];
  const timelines = new Map(threads.map((id) => [id, new Array<string>()]));
  const panels = [new Map<string, boolean>(), new Map<string, boolean>()];
  const updates: PendingUpdate[] = [];
  const activations: Activation[] = [];
  const violations: string[] = [];
  const failures: string[] = [];
  const clients: AppServerClient[] = [];
  let attached = new Set(initialAttachments);
  const required = () => panels.flatMap((panel) => [...panel].map(([threadId, canResume]) => ({ threadId, canResume })));
  const activeScopes = () => activations.filter((activation) => activation.epoch === epoch && !activation.finished);

  function createClient(): AppServerClient {
    const clientEpoch = epoch;
    const clientAttached = attached;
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
        if (!timelines.has(threadId)) violations.push(`${method} for unknown thread ${threadId}`);
        timelines.get(threadId)?.push(method);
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

  async function complete(update: PendingUpdate, success: boolean): Promise<void> {
    update.settled = true;
    const failuresBefore = failures.length;
    const updatesBefore = updates.length;
    if (success) {
      if (update.method === "thread/resume") update.attached.add(update.threadId);
      else update.attached.delete(update.threadId);
      if (update.epoch === epoch) {
        const events = timelines.get(update.threadId);
        events?.push(update.method === "thread/resume" ? "confirmed" : "released");
        if (required().some((interest) => interest.threadId === update.threadId && !interest.canResume)) events?.push("upstream");
      }
      update.reply.resolve({});
    } else update.reply.reject(new Error("generated transport failure"));
    await nextTask();
    if (!success && update.epoch === epoch) {
      if (
        !activations.some((scope) => scope.epoch === epoch && scope.threadId === update.threadId) &&
        updates.slice(updatesBefore).some((next) => next.epoch === epoch && next.threadId === update.threadId)
      )
        violations.push("failed update retried without new demand");
      const message = failures.at(-1) ?? "";
      if (!message.includes(update.threadId) || !message.includes("generated transport failure"))
        violations.push("subscription failure lost its thread or cause");
    }
    if (failures.length - failuresBefore !== Number(!success && update.epoch === epoch))
      violations.push("incorrect transport failure count");
  }

  function beginActivation(threadId: string | null): void {
    const result = `activation-${activations.length}`;
    const activation: Activation = { epoch, threadId, gate: deferred(), entered: false, finished: false, done: Promise.resolve() };
    activations.push(activation);
    activation.done = subscriptions
      .activate(threadId, () => {
        activation.entered = true;
        if (activation.epoch !== epoch) violations.push("retired activation entered its callback");
        if (updates.some((update) => update.epoch === epoch && update.threadId === threadId && !update.settled)) {
          violations.push("activation overtook a preceding update");
        }
        return activation.gate.promise.then(() => result);
      })
      .then(
        (value) => {
          if (value !== result) violations.push("activation returned the wrong operation result");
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
    observation: (): SubscriptionObservation => ({
      timelines: [...timelines.values()],
      attached: threads.map((thread) => attached.has(thread)),
      violations,
    }),
    async apply(event: Event): Promise<void> {
      switch (event.kind) {
        case "interest": {
          const panel = panels[event.panel];
          if (!panel) throw new Error("Unknown panel");
          if (event.mode === "upstream") timelines.get(event.thread)?.push("upstream");
          if (event.mode === "none") {
            if (
              panel.delete(event.thread) &&
              !panels.some((owner) => owner.has(event.thread)) &&
              updates.some(
                (update) =>
                  update.epoch === epoch && update.threadId === event.thread && update.method === "thread/resume" && !update.settled,
              )
            )
              timelines.get(event.thread)?.push("last owner left during resume");
          } else panel.set(event.thread, event.mode === "resume");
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
            subscriptions.reconcile();
            const count = updates.length;
            if (source === client) {
              attached.add(event.thread);
              timelines.get(event.thread)?.push("recorded");
            }
            subscriptions.record(event.thread, source);
            subscriptions.reconcile();
            if (source !== client && updates.length !== count) violations.push("retired attachment issued an update");
          }
          break;
        }
        case "reset":
          subscriptions.reset();
          epoch += 1;
          for (const events of timelines.values()) events.push("reset");
          attached = new Set();
          for (const panel of panels) panel.clear();
          client = createClient();
          break;
        case "reconcile":
          subscriptions.reconcile();
          break;
      }
      await nextTask();
    },
    async converge(): Promise<void> {
      for (const activation of activations) finish(activation);
      await nextTask();
      if (failures.length > 0) subscriptions.reconcile();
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
      await nextTask();
      if (updates.length !== count) violations.push("settled reconciliation issued another update");
    },
    async dispose(): Promise<void> {
      subscriptions.reset();
      epoch += 1;
      for (const activation of activations) finish(activation);
      for (const update of updates) if (!update.settled) update.reply.resolve({});
      await Promise.all(activations.map((activation) => activation.done));
      await nextTask();
    },
  };
}
