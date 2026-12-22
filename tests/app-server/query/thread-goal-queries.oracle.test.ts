/**
 * A goal notification supersedes a pending read and clears an earlier read error.
 *
 * ```ts
 * queries.applyNotification(cleared) // → a late read cannot restore the old goal
 * ```
 */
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
  check: definition.check,
  owns: ["src/app-server/query/thread-goal-queries.ts"],
  async driver(history, observe) {
    const { notification, read } = history;
    const pending = deferred<{ goal: ThreadGoal | null }>();
    const neighbor = deferred<{ goal: ThreadGoal | null }>();
    const reads = vi.fn((params: unknown) =>
      (params as { threadId?: string }).threadId === "thread" ? pending.promise : neighbor.promise,
    );
    const scope = queryScopeWithHandlers({ "thread/goal/get": reads });
    const queries = new AppServerThreadGoalQueries(scope);
    const listener = vi.fn();
    const unsubscribe = queries.observe("thread", listener);
    await vi.waitFor(() => expect(reads).toHaveBeenCalledOnce());
    const otherGoal = threadGoalFixture({ threadId: "other", objective: "Neighboring conversation" });
    const stopOther = queries.observe("other", () => {});
    const timeline: string[] = [];
    const stopChanges = queries.observeChanges((threadId, previous, next) => {
      if (threadId === "thread") timeline.push(next?.objective ?? (previous ? "cleared" : "no goal"));
    });
    if (read === "fails first") {
      pending.reject(new Error("goal unavailable"));
      await nextEventLoopTurn();
      observe("read failed before notification", listener.mock.calls.at(-1));
    }
    const current = threadGoalFixture({ objective: "Current notification" });
    queries.applyNotification(
      notification === "updated"
        ? {
            method: "thread/goal/updated",
            params: { threadId: "thread", turnId: null, goal: { ...current, createdAt: 1, updatedAt: 1 } },
          }
        : { method: "thread/goal/cleared", params: { threadId: "thread" } },
    );
    if (read === "fails late") pending.reject(new Error("goal unavailable"));
    if (read === "resolves late") pending.resolve({ goal: threadGoalFixture({ objective: "Stale read" }) });
    neighbor.resolve({ goal: otherGoal });
    await nextEventLoopTurn();
    observe("neighbor read", queries.snapshot("other")?.objective ?? null);
    observe("settled", [queries.snapshot("thread"), listener.mock.calls.at(-1)]);
    queries.applyNotification({ method: "thread/goal/cleared", params: { threadId: "thread" } });
    stopChanges();
    queries.applyNotification({
      method: "thread/goal/updated",
      params: { threadId: "thread", turnId: null, goal: { ...current, objective: "Changed after close", createdAt: 1, updatedAt: 2 } },
    });
    observe("goal changes before closing", timeline);
    stopOther();
    unsubscribe();
    scope.dispose();
  },
});
