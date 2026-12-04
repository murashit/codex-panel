import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { AppServerThreadGoalQueries } from "../../../src/app-server/query/thread-goal-queries";
import type { ThreadGoal } from "../../../src/domain/threads/goal";
import { deferred } from "../../support/async";
import { threadGoalFixture } from "../../support/thread-goal";
import { queryScopeWithHandlers } from "./query-scope-fixture";

describe("thread goal queries", () => {
  it("shares thread goal reads and scopes them by thread", async () => {
    const reads = vi.fn().mockResolvedValue({ goal: null });
    const scope = queryScopeWithHandlers({ "thread/goal/get": reads });
    const queries = new AppServerThreadGoalQueries(scope);
    const observed: (ThreadGoal | null)[] = [];

    const unsubscribeA = queries.observe("thread-a", (goal) => observed.push(goal));
    const unsubscribeB = queries.observe("thread-a", (goal) => observed.push(goal));
    queries.observe("thread-b", () => undefined)();

    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
    expect(reads).toHaveBeenCalledWith({ threadId: "thread-a" });
    expect(reads).toHaveBeenCalledWith({ threadId: "thread-b" });
    await vi.waitFor(() => expect(observed.length).toBeGreaterThanOrEqual(2));
    expect(observed.every((goal) => goal === null)).toBe(true);
    unsubscribeA();
    unsubscribeB();
  });

  it("publishes exact goal notification transitions once", () => {
    const scope = queryScopeWithHandlers({});
    const queries = new AppServerThreadGoalQueries(scope);
    const current = threadGoalFixture({ objective: "Current" });
    const next = threadGoalFixture({ objective: "Next", status: "paused", tokenBudget: 100, tokensUsed: 42, timeUsedSeconds: 12 });
    queries.applyNotification({
      method: "thread/goal/updated",
      params: { threadId: "thread", turnId: null, goal: { ...current, createdAt: 1, updatedAt: 1 } },
    });
    const firstPanelChanges = vi.fn();
    const secondPanelChanges = vi.fn();
    const unsubscribeFirstPanel = queries.observeChanges(firstPanelChanges);
    queries.observeChanges(secondPanelChanges);
    const notification = {
      method: "thread/goal/updated",
      params: { threadId: "thread", turnId: null, goal: { ...next, createdAt: 1, updatedAt: 1 } },
    } as const;

    queries.applyNotification(notification);
    expect(queries.snapshot("thread")).toEqual(next);
    expect(firstPanelChanges).toHaveBeenCalledExactlyOnceWith("thread", current, next);
    expect(secondPanelChanges).toHaveBeenCalledExactlyOnceWith("thread", current, next);

    unsubscribeFirstPanel();
    firstPanelChanges.mockClear();
    secondPanelChanges.mockClear();
    queries.applyNotification({
      method: "thread/goal/cleared",
      params: { threadId: "thread" },
    });
    expect(firstPanelChanges).not.toHaveBeenCalled();
    expect(secondPanelChanges).toHaveBeenCalledExactlyOnceWith("thread", next, null);
  });

  it.each([
    { notification: "updated", staleRead: "resolves" },
    { notification: "updated", staleRead: "rejects" },
    { notification: "cleared", staleRead: "resolves" },
  ] as const)(
    "keeps a goal $notification notification authoritative when its pending read $staleRead",
    async ({ notification, staleRead }) => {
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

      expect(queries.snapshot("thread")).toEqual(notification === "updated" ? current : null);
      expect(listener).toHaveBeenLastCalledWith(notification === "updated" ? current : null, null);
      unsubscribe();
      scope.dispose();
    },
  );

  it("unsubscribes one goal observer without interrupting another", () => {
    const scope = queryScopeWithHandlers({});
    const queries = new AppServerThreadGoalQueries(scope);
    const goal = threadGoalFixture({ objective: "Current" });
    queries.applyNotification({
      method: "thread/goal/updated",
      params: { threadId: "thread", turnId: null, goal: { ...goal, createdAt: 1, updatedAt: 1 } },
    });
    const firstPanel = vi.fn();
    const secondPanel = vi.fn();
    const unsubscribeFirst = queries.observe("thread", firstPanel);
    const unsubscribeSecond = queries.observe("thread", secondPanel);
    expect(firstPanel).toHaveBeenCalledWith(goal, null);
    expect(secondPanel).toHaveBeenCalledWith(goal, null);

    unsubscribeFirst();
    firstPanel.mockClear();
    secondPanel.mockClear();
    queries.applyNotification({
      method: "thread/goal/cleared",
      params: { threadId: "thread" },
    });
    expect(firstPanel).not.toHaveBeenCalled();
    expect(secondPanel).toHaveBeenCalledExactlyOnceWith(null, null);
    unsubscribeSecond();
    scope.dispose();
  });
});
