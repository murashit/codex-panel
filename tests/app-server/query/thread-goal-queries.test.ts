import { describe, expect, it, vi } from "vitest";
import { AppServerThreadGoalQueries } from "../../../src/app-server/query/thread-goal-queries";
import { threadGoalFixture } from "../../support/thread-goal";
import { queryScopeWithHandlers } from "./query-scope-fixture";

describe("thread goal queries", () => {
  it("delivers each thread's saved goal and shares one read between its observers", async () => {
    const first = threadGoalFixture({ threadId: "thread-a", objective: "Finish the first draft" });
    const second = threadGoalFixture({ threadId: "thread-b", objective: "Review the release" });
    const reads = vi.fn().mockImplementation(({ threadId }: { threadId: string }) => {
      const goal = [first, second].find((candidate) => candidate.threadId === threadId);
      return Promise.resolve({ goal: goal ? { ...goal, createdAt: 1, updatedAt: 1 } : null });
    });
    const scope = queryScopeWithHandlers({ "thread/goal/get": reads });
    const queries = new AppServerThreadGoalQueries(scope);
    const firstPanel = vi.fn();
    const otherFirstPanel = vi.fn();
    const secondPanel = vi.fn();
    queries.observe(first.threadId, firstPanel);
    queries.observe(first.threadId, otherFirstPanel);
    queries.observe(second.threadId, secondPanel);

    await vi.waitFor(() => {
      expect(firstPanel).toHaveBeenLastCalledWith(first, null);
      expect(otherFirstPanel).toHaveBeenLastCalledWith(first, null);
      expect(secondPanel).toHaveBeenLastCalledWith(second, null);
    });
    expect(reads).toHaveBeenCalledTimes(2);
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
