import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import { AppServerThreadGoalQueries } from "../../../src/app-server/query/thread-goal-queries";
import type { ThreadGoal } from "../../../src/domain/threads/goal";
import { deferred } from "../../support/async";
import { threadGoalFixture } from "../../support/thread-goal";
import { queryScopeWithHandlers } from "./query-scope-fixture";
import { expectedHistory } from "./thread-goal-queries.model";

oracleProperty({
  id: "goals.cache-notification",
  owns: ["src/app-server/query/thread-goal-queries.ts"],
  law: {
    statement: "A goal notification is authoritative over an already pending read, including a rejected read.",
    authority: "Thread goal query public subscription contract",
    limits: "Update or clear, then late success or failure.",
  },
  histories: ["updated", "cleared"].flatMap((notification) => ["resolves", "rejects"].map((staleRead) => ({ notification, staleRead }))),
  model: expectedHistory,
  async driver(history, observe) {
    const { notification, staleRead } = history;
    const pending = deferred<{ goal: ThreadGoal | null }>();
    const reads = vi.fn(() => pending.promise);
    const scope = queryScopeWithHandlers({ "thread/goal/get": reads });
    const queries = new AppServerThreadGoalQueries(scope);
    const listener = vi.fn();
    const unsubscribe = queries.observe("thread", listener);
    await vi.waitFor(() => expect(reads).toHaveBeenCalledOnce());
    const current = threadGoalFixture({ objective: "Current notification" });
    queries.applyNotification(
      notification === "updated"
        ? {
            method: "thread/goal/updated",
            params: { threadId: "thread", turnId: null, goal: { ...current, createdAt: 1, updatedAt: 1 } },
          }
        : { method: "thread/goal/cleared", params: { threadId: "thread" } },
    );
    if (staleRead === "rejects") pending.reject(new Error("stale goal unavailable"));
    else pending.resolve({ goal: threadGoalFixture({ objective: "Stale read" }) });
    await nextEventLoopTurn();

    observe("settled", [queries.snapshot("thread"), listener.mock.calls.at(-1)]);
    unsubscribe();
    scope.dispose();
  },
  check: (_, trace, expected) => differs("trace", "goals.cache-notification", trace, expected) ?? pass,
  calibrations: [
    {
      name: "late read resurrects prior goal",
      law: "goals.cache-notification",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "settled", value: ["obsolete", null] }],
    },
  ],
});
