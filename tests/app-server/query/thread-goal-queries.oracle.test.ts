import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import { AppServerThreadGoalQueries } from "../../../src/app-server/query/thread-goal-queries";
import type { ThreadGoal } from "../../../src/domain/threads/goal";
import { deferred } from "../../support/async";
import { threadGoalFixture } from "../../support/thread-goal";
import { queryScopeWithHandlers } from "./query-scope-fixture";
import { definition } from "./thread-goal-queries.model";

oracleProperty({
  ...definition,
  owns: ["src/app-server/query/thread-goal-queries.ts"],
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
});
