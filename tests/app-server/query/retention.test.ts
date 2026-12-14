import { expect, it, vi } from "vitest";
import { deferred } from "../../support/async";
import { AppServerThreadGoalQueries } from "../../../src/app-server/query/thread-goal-queries";
import { AppServerToolInventoryQueries } from "../../../src/app-server/query/tool-inventory-queries";
import { queryScopeWithHandlers } from "./query-scope-fixture";

const idleTimeout = 30 * 60 * 1000;

it("bounds idle thread resources including notification-first entries and protects observed ones", async () => {
  vi.useFakeTimers();
  const scope = queryScopeWithHandlers({
    "thread/goal/get": async () => ({ goal: null }),
    "mcpServerStatus/list": async () => ({ data: [], nextCursor: null }),
    "plugin/installed": async () => ({ marketplaces: [], marketplaceLoadErrors: [] }),
  });
  const goals = new AppServerThreadGoalQueries(scope);
  const tools = new AppServerToolInventoryQueries(scope);
  const clear = (threadId: string) => goals.applyNotification({ method: "thread/goal/cleared", params: { threadId } });
  clear("open");
  const stop = goals.observe("open", () => {});
  for (let i = 0; i < 200; i++) {
    clear(String(i));
    await tools.ensure(String(i));
  }
  expect(goals.snapshot("135")).toBeUndefined();
  expect(goals.snapshot("136")).toBeNull();
  expect(tools.snapshot("136")?.mcpServers).toEqual([]);
  expect(tools.snapshot("135")?.mcpServers).toBeNull();
  expect(goals.snapshot("199")).toBeNull();
  expect(tools.snapshot("199")?.mcpServers).toEqual([]);
  expect(scope.client.getQueryCache().getAll().length).toBeLessThanOrEqual(130);
  await vi.advanceTimersByTimeAsync(idleTimeout);
  expect(goals.snapshot("199")).toBeUndefined();
  expect(tools.snapshot("199")?.mcpServers).toBeNull();
  expect(goals.snapshot("open")).toBeNull();
  stop();
  await vi.advanceTimersByTimeAsync(idleTimeout);
  expect(goals.snapshot("open")).toBeUndefined();
});

it("keeps in-flight inventories until both independent reads have settled", async () => {
  const plugins = deferred<unknown>();
  const scope = queryScopeWithHandlers({
    "plugin/installed": () => plugins.promise,
    "mcpServerStatus/list": async () => ({ data: [], nextCursor: null }),
  });
  const tools = new AppServerToolInventoryQueries(scope);
  const inventory = Promise.all(Array.from({ length: 70 }, (_, i) => tools.ensure(String(i))));
  await vi.waitFor(() => expect(scope.client.isFetching()).toBe(1));
  plugins.resolve({ marketplaces: [], marketplaceLoadErrors: [] });
  expect((await inventory).every((result) => result.mcpServers?.length === 0)).toBe(true);
});

it("bounds notification-only diagnostics and retains unresolved issues until recovery", async () => {
  vi.useFakeTimers();
  const scope = queryScopeWithHandlers({});
  const tools = new AppServerToolInventoryQueries(scope);
  const update = (threadId: string, status: "ready" | "failed") =>
    tools.handleMcpStartupStatusUpdated({
      threadId,
      status,
      name: "notes",
      environmentId: null,
      error: status === "failed" ? "offline" : null,
      failureReason: null,
    });
  update("failed", "failed");
  for (let i = 0; i < 200; i++) update(String(i), "ready");
  expect(tools.snapshot("135")).toBeNull();
  expect(tools.snapshot("199")?.mcpDiagnostics[0]?.connectionStatus).toBe("connected");
  await vi.advanceTimersByTimeAsync(idleTimeout);
  expect(tools.snapshot("199")).toBeNull();
  expect(tools.snapshot("failed")?.mcpDiagnostics[0]?.message).toBe("offline");
  update("failed", "ready");
  await vi.advanceTimersByTimeAsync(idleTimeout);
  expect(tools.snapshot("failed")).toBeNull();
});
