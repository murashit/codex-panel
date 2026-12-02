import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { ThreadRecord } from "../../../src/app-server/protocol/thread";
import type { TurnItem, TurnRecord } from "../../../src/app-server/protocol/turn";
import type { AppServerRequestClient } from "../../../src/app-server/services/request-client";
import {
  clearThreadGoal,
  listThreads,
  readThreadForArchiveExport,
  setThreadGoal,
  threadFromAppServerRecord,
} from "../../../src/app-server/services/threads";
import {
  appServerAgentMessageFixture,
  appServerTurnFixture,
  appServerUserMessageFixture as userMessage,
} from "../../support/app-server-records";
import { deferred } from "../../support/async";
import { threadListRecord } from "../../support/thread-catalog";

describe("app-server thread response adapters", () => {
  it("marks explicit goal edits, status changes, and clearing as user instructions", async () => {
    const request = vi.fn().mockResolvedValue({});
    const client = { request };

    await setThreadGoal(client, "thread", { objective: "Draft without sending", tokenBudget: null });
    await setThreadGoal(client, "thread", { status: "paused" });
    await clearThreadGoal(client, "thread");

    expect(request.mock.calls).toEqual([
      ["thread/goal/set", { threadId: "thread", origin: "user", objective: "Draft without sending", tokenBudget: null }],
      ["thread/goal/set", { threadId: "thread", origin: "user", status: "paused" }],
      ["thread/goal/clear", { threadId: "thread", origin: "user" }],
    ]);
  });

  it.each([
    { parent: "current-parent", expected: "current-parent" },
    { parent: null, expected: "legacy-parent" },
  ])("resolves the child owner to $expected when the current parent is $parent", ({ parent, expected }) => {
    const thread = threadFromAppServerRecord({
      ...threadListRecord({ id: "child" }),
      parentThreadId: parent,
      source: { subAgent: { thread_spawn: { parent_thread_id: "legacy-parent" } } },
    });
    expect(thread.provenance).toEqual({ kind: "subagent", parentThreadId: expected });
  });

  it("keeps threads from an unfamiliar source visible in the catalog", async () => {
    const request = vi.fn().mockResolvedValue({
      data: [{ ...threadListRecord({ id: "future" }), source: { futureClient: {} } }],
      nextCursor: null,
    });
    await expect(listThreads({ request }, "/vault", {})).resolves.toMatchObject([{ id: "future" }]);
  });

  it("identifies only the built-in pinned section when a custom section shares its name", () => {
    const base = { id: "thread", preview: "Work", name: null, createdAt: 1, updatedAt: 2 };

    expect(
      threadFromAppServerRecord({
        ...base,
        section: { id: "01984de2-8f74-7c91-a3b2-5c5e937cf318", name: "Pinned", appearance: null },
      }).isPinned,
    ).toBe(true);
    expect(threadFromAppServerRecord({ ...base, section: { id: "custom", name: "Pinned", appearance: null } }).isPinned).toBeUndefined();
  });

  it("stops a complete thread-list scan before requesting another page after cancellation", async () => {
    const firstPage = deferred<{ data: never[]; nextCursor: string }>();
    const request = vi.fn().mockImplementationOnce(() => firstPage.promise);
    const client = { request };
    const abort = new AbortController();

    const scan = listThreads(client, "/vault", { signal: abort.signal });
    abort.abort();
    firstPage.resolve({ data: [], nextCursor: "page-2" });

    await expect(scan).rejects.toMatchObject({ name: "AbortError" });
    expect(request).toHaveBeenCalledOnce();
  });

  it("reads every paginated turn and item page for archive export", async () => {
    const { request, client } = paginatedArchiveFixture(
      [
        { cursor: null, nextCursor: "item-page-2", data: [{ turnId: "turn-1", item: userMessage("user-1", "First question") }] },
        {
          cursor: "item-page-2",
          nextCursor: null,
          data: [
            { turnId: "turn-1", item: agentMessage("agent-1", "First answer") },
            { turnId: "turn-2", item: userMessage("user-2", "Second question") },
            { turnId: "turn-2", item: agentMessage("agent-2", "Second answer") },
          ],
        },
      ],
      [
        { cursor: null, nextCursor: "turn-page-2", data: [archiveTurn("turn-1")] },
        { cursor: "turn-page-2", nextCursor: null, data: [archiveTurn("turn-2")] },
      ],
    );
    const archived = await readThreadForArchiveExport(client, "thread");

    expect(request).toHaveBeenCalledWith("thread/read", { threadId: "thread", includeTurns: false });
    expect(request).toHaveBeenCalledWith(
      "thread/turns/list",
      expect.objectContaining({ threadId: "thread", sortDirection: "asc", itemsView: "notLoaded" }),
    );
    expect(request).toHaveBeenCalledWith("thread/items/list", expect.objectContaining({ threadId: "thread", sortDirection: "asc" }));
    expect(archived.transcriptEntries).toEqual([
      { kind: "user", text: "First question", timestamp: 1 },
      { kind: "assistant", text: "First answer", timestamp: 2 },
      { kind: "user", text: "Second question", timestamp: 1 },
      { kind: "assistant", text: "Second answer", timestamp: 2 },
    ]);
  });

  it.each(["legacy", undefined, "future-mode"])("exports inline archive history for historyMode %s", async (mode) => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ thread: archiveThread(mode) })
      .mockResolvedValueOnce({ thread: archiveThread(mode, [archiveTurn("turn-1", [userMessage("user", "Legacy prompt")])]) });

    await expect(readThreadForArchiveExport({ request }, "thread")).resolves.toMatchObject({
      transcriptEntries: [{ kind: "user", text: "Legacy prompt" }],
    });
    expect(request.mock.calls).toEqual([
      ["thread/read", { threadId: "thread", includeTurns: false }],
      ["thread/read", { threadId: "thread", includeTurns: true }],
    ]);
  });

  it("rejects repeated archive item cursors", async () => {
    const { request, client } = paginatedArchiveFixture([
      { cursor: null, nextCursor: "same", data: [] },
      { cursor: "same", nextCursor: "same", data: [] },
    ]);

    await expect(readThreadForArchiveExport(client, "thread")).rejects.toThrow("repeated archive item cursor");
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("rejects archive items that reference an unknown turn", async () => {
    const { client } = paginatedArchiveFixture([
      {
        cursor: null,
        data: [{ turnId: "missing-turn", item: userMessage("user", "Orphaned") }],
        nextCursor: null,
      },
    ]);

    await expect(readThreadForArchiveExport(client, "thread")).rejects.toThrow("archive item for unknown turn missing-turn");
  });

  it.each([
    { archived: true, recency: {} },
    { archived: false, recency: { recencyAt: 30 } },
    { archived: true, recency: { recencyAt: null } },
  ])("maps listed threads with archive and recency state: %j", async ({ archived, recency }) => {
    const request = vi.fn().mockResolvedValue({
      data: [{ id: "thread-1", preview: "Preview", name: null, createdAt: 10, updatedAt: 20, ...recency }],
    });

    await expect(listThreads({ request }, "/vault", { archived })).resolves.toEqual([
      {
        id: "thread-1",
        preview: "Preview",
        name: null,
        archived,
        ephemeral: false,
        createdAt: 10,
        updatedAt: 20,
        ...recency,
        provenance: { kind: "interactive" },
      },
    ]);
    expect(request).toHaveBeenCalledWith("thread/list", {
      cwd: "/vault",
      archived,
      sortKey: "recency_at",
      sortDirection: "desc",
    });
  });

  it("lists visible threads in server order across sparse pages and stops at a repeated cursor", async () => {
    const page = fc.array(fc.constantFrom("interactive", "subagent", "ephemeral"), { maxLength: 5 });
    await fc.assert(
      fc.asyncProperty(fc.array(page, { minLength: 2, maxLength: 8 }), fc.boolean(), fc.nat(), async (pages, archived, cycleIndex) => {
        const records = pages.map((kinds, index) =>
          kinds.map((kind, row) =>
            threadListRecord({
              id: `thread-${index}-${row}`,
              ephemeral: kind === "ephemeral",
              source: kind === "subagent" ? { subAgent: "review" } : "cli",
            }),
          ),
        );
        const visible = pages.flatMap((kinds, index) =>
          kinds.flatMap((kind, row) => (kind === "interactive" ? [`thread-${index}-${row}`] : [])),
        );
        for (const cycle of [false, true]) {
          // The server selects a page by cursor. Returning canned replies in call order
          // would let a client advance even if it sent the wrong cursor.
          const pageIndex = new Map<string | null, number>(records.map((_, i) => [i === 0 ? null : `cursor-${i}`, i]));
          const finalCursor = cycle ? `cursor-${1 + (cycleIndex % (records.length - 1))}` : null;
          const request = vi
            .fn()
            .mockImplementation(
              (method: string, params: { cursor?: string; archived: boolean; cwd: string; sortKey: string; sortDirection: string }) => {
                expect(method).toBe("thread/list");
                expect(params).toMatchObject({ archived, cwd: "/vault", sortKey: "recency_at", sortDirection: "desc" });
                const cursor = params.cursor ?? null;
                const index = pageIndex.get(cursor);
                if (index === undefined) throw new Error(`Unexpected or already visited cursor ${cursor}`);
                pageIndex.delete(cursor);
                return Promise.resolve({
                  data: records[index],
                  nextCursor: index + 1 < records.length ? `cursor-${index + 1}` : finalCursor,
                  readStates: null,
                  backwardsCursor: null,
                });
              },
            );
          const scan = listThreads({ request }, "/vault", { archived });
          const cycleError = expect.stringContaining("repeated thread list cursor");
          const outcome = cycle ? { status: "rejected", reason: { message: cycleError } } : { status: "fulfilled", value: visible };
          await expect(Promise.allSettled([scan.then((threads) => threads.map((thread) => thread.id))])).resolves.toMatchObject([outcome]);
          expect(pageIndex.size).toBe(0);
        }
      }),
    );
  });
});

function archiveThread(historyMode: string | undefined, turns: readonly TurnRecord[] = []): ThreadRecord {
  return {
    id: "thread",
    ...(historyMode !== undefined && { historyMode }),
    preview: "Archive",
    name: "Archive",
    createdAt: 1,
    updatedAt: 2,
    turns,
  };
}

function archiveTurn(id: string, items: readonly TurnItem[] = []): TurnRecord {
  return appServerTurnFixture({
    id,
    items: [...items],
    itemsView: items.length > 0 ? "full" : "notLoaded",
    status: "completed",
    startedAt: 1,
    completedAt: 2,
    durationMs: 1_000,
  });
}

function agentMessage(id: string, text: string): TurnItem {
  return appServerAgentMessageFixture(id, text, { phase: null });
}

interface ArchivePage {
  cursor: string | null;
  nextCursor: string | null;
  data: unknown[];
}

function paginatedArchiveFixture(
  items: ArchivePage[],
  turns: ArchivePage[] = [{ cursor: null, nextCursor: null, data: [archiveTurn("turn-1")] }],
) {
  const request = vi.fn(async (method: string, params: { cursor?: string | null }) => {
    if (method === "thread/read") return { thread: archiveThread("paginated") };
    const pages = method === "thread/turns/list" ? turns : method === "thread/items/list" ? items : [];
    const page = pages.find((page) => page.cursor === params.cursor);
    if (!page) throw new Error(`Unexpected ${method} cursor ${String(params.cursor)}`);
    return { data: page.data, nextCursor: page.nextCursor, backwardsCursor: null };
  });
  return { request, client: { request } as unknown as AppServerRequestClient };
}
