import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { BUILT_IN_PINNED_THREAD_SECTION_ID } from "../../../../src/app-server/protocol/thread";
import { ThreadCatalog } from "../../../../src/app-server/query/thread-catalog/thread-catalog";
import type { Thread } from "../../../../src/domain/threads/model";
import type { Thread as AppServerThread } from "../../../../src/generated/app-server/v2/Thread";
import { deferred } from "../../../support/async";
import { panelThreadFixture } from "../../../support/panel-thread";
import { type ThreadListReader, threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";
import { queryScopeWithHandlers } from "../query-scope-fixture";

describe("thread catalog", () => {
  it("reuses a successful empty active thread query for reads and new observers", async () => {
    const fetchThreads = vi.fn<ThreadListReader>().mockResolvedValue([]);
    const { catalog } = threadCatalogFixture(fetchThreads);

    await catalog.fetchActiveThreads();
    const listener = vi.fn();
    const unsubscribe = catalog.observeActiveThreadsResult(listener);
    try {
      expect(listener).toHaveBeenCalledExactlyOnceWith({
        value: [],
        error: null,
        isFetching: false,
        hasMore: false,
        isFetchingNextPage: false,
      });
    } finally {
      unsubscribe();
    }
    await expect(catalog.fetchActiveThreads()).resolves.toEqual([]);

    expect(fetchThreads).toHaveBeenCalledOnce();
  });

  it("preserves the last-known-good active thread list when a refresh fails", async () => {
    const fetchThreads = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([{ ...threadListRecord({ id: "target" }), name: "cached" }])
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([threadListRecord({ id: "target", name: "refreshed" })]);
    const { catalog } = threadCatalogFixture(fetchThreads);
    await catalog.refreshActiveThreads();

    await expect(catalog.refreshActiveThreads()).rejects.toThrow("offline");
    catalog.acceptFacts({ type: "thread-renamed", threadId: "target", name: "from-event" });
    expect(catalog.activeThreadsSnapshot()?.[0]?.name).toBe("from-event");
    await expect(catalog.fetchActiveThreads()).resolves.toMatchObject([{ ...thread("target"), name: "refreshed" }]);
  });

  it("shares concurrent active thread refreshes within one resource identity", async () => {
    const pending = deferred<readonly AppServerThread[]>();
    const fetchThreads = vi.fn(() => pending.promise);
    const { catalog } = threadCatalogFixture(fetchThreads);

    const first = catalog.refreshActiveThreads();
    const second = catalog.refreshActiveThreads();
    await nextEventLoopTurn();

    expect(fetchThreads).toHaveBeenCalledOnce();
    pending.resolve([threadListRecord({ id: "shared" })]);
    await Promise.all([first, second]);
    expect(catalog.activeThreadsSnapshot()).toMatchObject([thread("shared")]);
  });

  it("includes an unrelated next page even when the replacement is being created or archived", async () => {
    const source = thread("source");
    const child = thread("child");
    const older = thread("older");
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [source], nextCursor: "older" })
      .mockResolvedValueOnce({ data: [child, older], nextCursor: null });
    const catalog = catalogWithListHandler(listThreads);
    await catalog.fetchActiveThreads();
    const pending = catalog.beginReplacement(source.id);
    const loadMore = catalog.loadMoreActiveThreads();
    await nextEventLoopTurn();
    expect(listThreads).toHaveBeenCalledWith(expect.objectContaining({ cursor: "older" }));
    expect(catalog.activeThreadsSnapshot()).toEqual([source]);

    pending.attach(child);
    await loadMore;
    expect(catalog.activeThreadsSnapshot()).toEqual([source, older]);
    expect(catalog.hasMoreActiveThreads()).toBe(false);
    pending.finish(false);
    expect(new Set(catalog.activeThreadsSnapshot())).toEqual(new Set([source, child, older]));
  });

  it.each(["thread-archived", "thread-deleted"] as const)("keeps %s authoritative over an earlier resume read", async (type) => {
    const { catalog } = threadCatalogFixture(async () => [threadListRecord({ id: "target" })]);
    await catalog.fetchActiveThreads();
    const finish = deferred();
    const read = catalog.withResumePublication("target", async (publish) => {
      await finish.promise;
      return publish(thread("target"));
    });
    catalog.acceptFacts({ type, threadId: "target" });
    finish.resolve();
    await expect(read).resolves.toBeNull();
    expect(catalog.activeThreadsSnapshot()?.map((row) => row.id)).not.toContain("target");
    await expect(catalog.withResumePublication("target", async (publish) => publish(thread("target")))).resolves.toEqual(thread("target"));
  });

  it("orders resume publication against archive facts held for fork replacement", async () => {
    const { catalog } = threadCatalogFixture(async () => [threadListRecord({ id: "source" })]);
    await catalog.fetchActiveThreads();
    const replacement = catalog.beginReplacement("source", "retry");
    const release = deferred();
    const resume = () =>
      catalog.withResumePublication("source", async (publish) => {
        await release.promise;
        return publish(thread("source"));
      });
    const beforeArchive = resume();
    catalog.acceptFacts({ type: "thread-archived", threadId: "source" }, { type: "thread-unarchived", threadId: "source" });
    const afterRestore = resume();
    replacement.finish(true);
    release.resolve();
    await expect(Promise.all([beforeArchive, afterRestore])).resolves.toEqual([null, thread("source")]);
  });

  it("keeps active and archived thread list snapshots separate", async () => {
    const fetchThreads = vi.fn((archived: boolean) => Promise.resolve([threadListRecord({ id: archived ? "archived" : "active" })]));
    const { catalog } = threadCatalogFixture(fetchThreads);

    await catalog.refreshActiveThreads();
    await expect(catalog.refreshArchivedThreads()).resolves.toMatchObject([thread("archived", true)]);

    expect(catalog.activeThreadsSnapshot()).toMatchObject([thread("active")]);
    expect(catalog.archivedThreadsSnapshot()).toMatchObject([thread("archived", true)]);

    const archivedResults = vi.fn();
    const stop = catalog.watchArchivedThreads(({ value }) => archivedResults(value));
    try {
      expect(archivedResults).toHaveBeenLastCalledWith([expect.objectContaining(thread("archived", true))]);
      catalog.acceptFacts({ type: "thread-deleted", threadId: "archived" });
      expect(archivedResults).toHaveBeenLastCalledWith([]);
      expect(catalog.activeThreadsSnapshot()).toMatchObject([thread("active")]);
    } finally {
      stop();
    }
  });

  it("keeps the last observed value when another listener closes the observation during publication", async () => {
    const { catalog } = threadCatalogFixture(async () => [threadListRecord({ id: "archived" })]);
    await catalog.refreshArchivedThreads();
    const archived = vi.fn();
    let stopSecond: (() => void) | undefined;
    const stopFirst = catalog.watchArchivedThreads(({ value }) => {
      if (value?.length === 0) stopSecond?.();
    });
    stopSecond = catalog.watchArchivedThreads(archived);
    catalog.acceptFacts({ type: "thread-deleted", threadId: "archived" });

    expect(archived).toHaveBeenCalledOnce();
    expect(archived.mock.lastCall?.[0].value).toMatchObject([thread("archived", true)]);
    stopFirst();
  });

  it("loads active thread history one page at a time", async () => {
    const { catalog, listThreads } = paginatedCatalogFixture();

    await catalog.refreshActiveThreads();
    expect(catalog.hasMoreActiveThreads()).toBe(true);
    expect(listThreads).toHaveBeenCalledOnce();

    catalog.acceptFacts({ type: "thread-renamed", threadId: "first", name: "renamed" });
    await catalog.loadMoreActiveThreads();
    expect(catalog.activeThreadsSnapshot()).toEqual([{ ...thread("first"), name: "renamed" }, thread("second")]);
    expect(catalog.hasMoreActiveThreads()).toBe(false);
    expect(catalog.recentActiveThreadsSnapshot()).toEqual([{ ...thread("first"), name: "renamed" }]);
    expect(listThreads).toHaveBeenNthCalledWith(2, {
      cwd: "/vault",
      cursor: "page-2",
      archived: false,
      sortKey: "recency_at",
      sortDirection: "desc",
    });
  });

  it("loads every pinned thread before paginating unpinned history", async () => {
    const listThreads = vi.fn((params: unknown) => {
      const request = params as { sectionId?: string; cursor?: string };
      if (request.sectionId === BUILT_IN_PINNED_THREAD_SECTION_ID) {
        return request.cursor === "pinned-page-2"
          ? Promise.resolve({
              data: [{ ...thread("older-pinned"), section: { id: BUILT_IN_PINNED_THREAD_SECTION_ID, name: "Pinned" } }],
              nextCursor: null,
            })
          : Promise.resolve({
              data: [{ ...thread("pinned"), section: { id: BUILT_IN_PINNED_THREAD_SECTION_ID, name: "Pinned" } }],
              nextCursor: "pinned-page-2",
            });
      }
      if (request.cursor === "page-2") return Promise.resolve({ data: [thread("older")], nextCursor: null });
      return Promise.resolve({
        data: [
          { ...thread("pinned"), section: { id: BUILT_IN_PINNED_THREAD_SECTION_ID, name: "Pinned" } },
          { ...thread("recent"), recencyAt: 10 },
        ],
        nextCursor: "page-2",
      });
    });
    const catalog = new ThreadCatalog(queryScopeWithHandlers({ "thread/list": listThreads }));

    await catalog.refreshActiveThreads();
    expect(catalog.activeThreadsSnapshot()).toMatchObject([
      { id: "pinned", isPinned: true },
      { id: "older-pinned", isPinned: true },
      { id: "recent" },
    ]);
    await catalog.loadMoreActiveThreads();
    expect(catalog.activeThreadsSnapshot()).toMatchObject([
      { id: "pinned", isPinned: true },
      { id: "older-pinned", isPinned: true },
      { id: "recent" },
      { id: "older" },
    ]);
    expect(catalog.recentActiveThreadsSnapshot()?.map((thread) => thread.id)).toEqual(["pinned", "older-pinned", "recent"]);
    expect(listThreads).toHaveBeenCalledWith(expect.objectContaining({ sectionId: BUILT_IN_PINNED_THREAD_SECTION_ID }));
    expect(listThreads).toHaveBeenCalledWith(
      expect.objectContaining({ sectionId: BUILT_IN_PINNED_THREAD_SECTION_ID, cursor: "pinned-page-2" }),
    );
    expect(listThreads).toHaveBeenCalledWith(expect.not.objectContaining({ sectionId: expect.anything() }));
    expect(listThreads).toHaveBeenCalledWith(expect.objectContaining({ cursor: "page-2" }));
  });

  it("moves an opened older thread to the front without discarding loaded history", async () => {
    const recent = { ...thread("recent"), recencyAt: 20 };
    const older = { ...thread("older"), recencyAt: 10 };
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [recent], nextCursor: "page-2" })
      .mockResolvedValueOnce({ data: [older], nextCursor: null });
    const catalog = catalogWithListHandler(listThreads);
    await catalog.refreshActiveThreads();
    await catalog.loadMoreActiveThreads();

    catalog.acceptFacts({ type: "thread-upserted", thread: { ...older, recencyAt: 30 } });

    expect(catalog.activeThreadsSnapshot()?.map((item) => item.id)).toEqual(["older", "recent"]);
    expect(catalog.recentActiveThreadsSnapshot()?.map((item) => item.id)).toEqual(["older"]);
    expect(listThreads).toHaveBeenCalledTimes(2);
  });

  it("keeps the recent window stable across event projections", async () => {
    const { catalog } = paginatedCatalogFixture();
    await catalog.refreshActiveThreads();
    await catalog.loadMoreActiveThreads();

    catalog.acceptFacts({ type: "thread-upserted", thread: { ...thread("new"), recencyAt: 30 } });
    expect(catalog.recentActiveThreadsSnapshot()?.map((item) => item.id)).toEqual(["new"]);

    catalog.acceptFacts({ type: "thread-deleted", threadId: "new" }, { type: "thread-deleted", threadId: "first" });
    expect(catalog.recentActiveThreadsSnapshot()?.map((item) => item.id)).toEqual(["second"]);
  });

  it("shares concurrent Load more requests through the InfiniteQuery", async () => {
    const nextPage = deferred<{ data: ReturnType<typeof thread>[]; nextCursor: null }>();
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [thread("first")], nextCursor: "page-2" })
      .mockImplementationOnce(() => nextPage.promise);
    const catalog = catalogWithListHandler(listThreads);
    await catalog.refreshActiveThreads();

    const first = catalog.loadMoreActiveThreads();
    const second = catalog.loadMoreActiveThreads();
    await nextEventLoopTurn();

    expect(listThreads).toHaveBeenCalledTimes(2);
    nextPage.resolve({ data: [thread("second")], nextCursor: null });
    await Promise.all([first, second]);
    expect(catalog.activeThreadsSnapshot()).toEqual([thread("first"), thread("second")]);
  });

  it("can open the Threads view before an earlier archived inventory request has returned", async () => {
    const archived = deferred<AppServerThread[]>();
    const { catalog } = threadCatalogFixture(async (isArchived) => (isArchived ? archived.promise : [threadListRecord({ id: "current" })]));
    const settings = catalog.refreshArchivedThreads();
    await nextEventLoopTurn();
    let active: string[] | undefined;
    const opening = catalog.fetchActiveThreads().then((rows) => {
      active = rows.map(({ id }) => id);
    });
    await nextEventLoopTurn();
    const availableBeforeArchiveReply = active;
    archived.resolve([threadListRecord({ id: "filed" })]);
    await Promise.all([settings, opening]);
    expect(availableBeforeArchiveReply).toEqual(["current"]);
  });

  it("refreshes the active list without cancelling or waiting for a pending archived list", async () => {
    const archived = deferred<AppServerThread[]>();
    const older = deferred<AppServerThread[]>();
    let first = "old";
    const { catalog } = threadCatalogFixture(async (isArchived, cursor) => {
      if (isArchived) return archived.promise;
      if (cursor) return older.promise;
      return { data: [threadListRecord({ id: first })], nextCursor: "more" };
    });
    await catalog.fetchActiveThreads();
    const settings = catalog.refreshArchivedThreads();
    await nextEventLoopTurn();
    const expansion = catalog.loadMoreActiveThreads();
    await nextEventLoopTurn();
    first = "current";
    let refreshed = false;
    const refresh = catalog.refreshActiveThreads().then(() => {
      refreshed = true;
    });
    await nextEventLoopTurn();
    const refreshedIndependently = refreshed;
    archived.resolve([threadListRecord({ id: "filed" })]);
    older.resolve([threadListRecord({ id: "stale" })]);
    await Promise.all([expansion, refresh]);
    expect(refreshedIndependently).toBe(true);
    expect(catalog.activeThreadsSnapshot()?.map((row) => row.id)).toEqual(["current"]);
    expect((await settings).map((row) => row.id)).toEqual(["filed"]);
  });

  it("does not append a stale load-more page after a newer first-page refresh", async () => {
    const oldPage = deferred<{ data: ReturnType<typeof thread>[]; nextCursor: string | null }>();
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [thread("old-first")], nextCursor: "old-page-2" })
      .mockImplementationOnce(() => oldPage.promise)
      .mockResolvedValueOnce({ data: [thread("new-first")], nextCursor: "new-page-2" });
    const catalog = catalogWithListHandler(listThreads);
    await catalog.refreshActiveThreads();

    const loadMore = catalog.loadMoreActiveThreads();
    await nextEventLoopTurn();
    await catalog.refreshActiveThreads();
    oldPage.resolve({ data: [thread("old-second")], nextCursor: null });

    await loadMore;
    expect(catalog.activeThreadsSnapshot()).toEqual([thread("new-first")]);
    expect(catalog.hasMoreActiveThreads()).toBe(true);
  });

  it.each(["fork replacement", "deletion"])("finishes a requested page from the current cursor after a %s", async (action) => {
    const source = thread("source");
    const child = thread("child");
    const older = thread("older");
    const stale = deferred<{ data: Thread[]; nextCursor: null }>();
    const currentPage = deferred<{ data: Thread[]; nextCursor: null }>();
    let firstPage = { data: [source], nextCursor: "before" };
    const catalog = catalogWithListHandler(async (params) => {
      const { cursor, archived } = params as { cursor?: string; archived?: boolean };
      if (archived) return { data: [], nextCursor: null };
      if (cursor === "before") return stale.promise;
      return cursor === "after" ? currentPage.promise : firstPage;
    });
    await catalog.fetchActiveThreads();
    const replacement = action === "fork replacement" ? catalog.beginReplacement(source.id) : null;
    replacement?.attach(child);
    const loadMore = catalog.loadMoreActiveThreads();
    await nextEventLoopTurn();
    firstPage = { data: [child], nextCursor: "after" };
    if (replacement) replacement.finish(true);
    else catalog.acceptFacts({ type: "thread-deleted", threadId: source.id });
    stale.resolve({ data: [source], nextCursor: null });
    await nextEventLoopTurn();
    catalog.acceptFacts({ type: replacement ? "thread-archived" : "thread-deleted", threadId: source.id });
    currentPage.resolve({ data: [older], nextCursor: null });
    await loadMore;

    expect(catalog.activeThreadsSnapshot()).toEqual([child, older]);
    expect(catalog.hasMoreActiveThreads()).toBe(false);
  });

  it("projects an exact event without preserving a synthetic page boundary", async () => {
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [thread("old-first"), thread("old-second")], nextCursor: "page-2" })
      .mockResolvedValueOnce({ data: [thread("new-first"), thread("old-first")], nextCursor: "page-2" });
    const catalog = catalogWithListHandler(listThreads);
    await catalog.refreshActiveThreads();

    catalog.acceptFacts({ type: "thread-upserted", thread: thread("new-first") });
    expect(catalog.activeThreadsSnapshot()?.map((item) => item.id)).toEqual(["new-first", "old-first", "old-second"]);
    expect(listThreads).toHaveBeenCalledOnce();

    await catalog.refreshActiveThreads();

    expect(catalog.activeThreadsSnapshot()?.map((item) => item.id)).toEqual(["new-first", "old-first"]);
    expect(catalog.hasMoreActiveThreads()).toBe(true);
  });

  it("refreshes a structurally invalidated cursor chain before loading more", async () => {
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [thread("old-first")], nextCursor: "old-page-2" })
      .mockResolvedValueOnce({ data: [thread("event-thread")], nextCursor: "new-page-2" })
      .mockResolvedValueOnce({ data: [thread("new-second")], nextCursor: null });
    const catalog = catalogWithListHandler(listThreads);
    await catalog.refreshActiveThreads();
    catalog.acceptFacts({ type: "thread-upserted", thread: thread("event-thread") });

    await catalog.loadMoreActiveThreads();
    expect(catalog.activeThreadsSnapshot()).toEqual([thread("event-thread"), thread("new-second")]);
    expect(listThreads).toHaveBeenNthCalledWith(3, {
      cwd: "/vault",
      cursor: "new-page-2",
      archived: false,
      sortKey: "recency_at",
      sortDirection: "desc",
    });
  });

  it("updates a loaded thread in place instead of inventing a new rank", async () => {
    const { catalog, listThreads } = paginatedCatalogFixture();
    await catalog.refreshActiveThreads();
    await catalog.loadMoreActiveThreads();

    catalog.acceptFacts({ type: "thread-upserted", thread: { ...thread("second"), name: "Updated without re-ranking" } });

    expect(catalog.activeThreadsSnapshot()).toEqual([thread("first"), { ...thread("second"), name: "Updated without re-ranking" }]);
    expect(listThreads).toHaveBeenCalledTimes(2);
  });

  it("reports a failed replacement read to observers without losing a confirmed rename", async () => {
    const stale = deferred<readonly AppServerThread[]>();
    const offline = new Error("offline");
    const read = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([threadListRecord({ id: "target", name: "original" })])
      .mockReturnValueOnce(stale.promise)
      .mockRejectedValueOnce(offline);
    const { catalog } = threadCatalogFixture(read);
    await catalog.fetchActiveThreads();
    const listener = vi.fn();
    const stop = catalog.observeActiveThreadsResult(listener);
    try {
      const refresh = catalog.refreshActiveThreads();
      await nextEventLoopTurn();
      catalog.acceptFacts({ type: "thread-renamed", threadId: "target", name: "confirmed" });
      stale.resolve([threadListRecord({ id: "target", name: "stale" })]);
      await expect(refresh).rejects.toThrow("offline");
      expect(listener).toHaveBeenLastCalledWith(
        expect.objectContaining({
          error: offline,
          isFetching: false,
          value: [expect.objectContaining({ id: "target", name: "confirmed" })],
        }),
      );
    } finally {
      stop();
    }
  });

  it("preserves an in-flight refresh after applying an exact event", async () => {
    const staleRead = deferred<{ data: ReturnType<typeof thread>[]; nextCursor: null }>();
    const listThreads = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ ...thread("target"), name: "initial" }], nextCursor: null })
      .mockImplementationOnce(() => staleRead.promise)
      .mockResolvedValueOnce({ data: [{ ...thread("target"), name: "authoritative" }], nextCursor: null });
    const catalog = catalogWithListHandler(listThreads);
    await catalog.refreshActiveThreads();

    const refresh = catalog.refreshActiveThreads();
    await nextEventLoopTurn();
    catalog.acceptFacts({ type: "thread-renamed", threadId: "target", name: "from-event" });

    expect(catalog.activeThreadsSnapshot()?.[0]?.name).toBe("from-event");
    staleRead.resolve({ data: [{ ...thread("target"), name: "stale" }], nextCursor: null });
    await refresh;
    await vi.waitFor(() => expect(catalog.activeThreadsSnapshot()?.[0]?.name).toBe("authoritative"));
    expect(listThreads).toHaveBeenCalledTimes(3);
  });

  it("returns the refreshed rows to an initial reader interrupted by an exact event", async () => {
    const staleRead = deferred<{ data: ReturnType<typeof thread>[]; nextCursor: null }>();
    const currentRead = deferred<{ data: Thread[]; nextCursor: null }>();
    const listThreads = vi.fn().mockReturnValueOnce(staleRead.promise).mockReturnValueOnce(currentRead.promise);
    const catalog = catalogWithListHandler(listThreads);

    const initial = catalog.fetchActiveThreads();
    await nextEventLoopTurn();
    catalog.acceptFacts({ type: "thread-renamed", threadId: "target", name: "from-event" });
    staleRead.resolve({ data: [{ ...thread("target"), name: "stale" }], nextCursor: null });

    await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(2));
    const current = [{ ...thread("target"), name: "authoritative" }];
    currentRead.resolve({ data: current, nextCursor: null });
    await expect(initial).resolves.toEqual(current);
    expect(catalog.activeThreadsSnapshot()).toEqual(current);
  });

  it("refetches after an exact lifecycle fact arrives following an initial thread read failure", async () => {
    const listThreads = vi
      .fn()
      .mockRejectedValueOnce(new Error("threads offline"))
      .mockResolvedValueOnce({ data: [thread("created")], nextCursor: null });
    const catalog = catalogWithListHandler(listThreads);

    await expect(catalog.refreshActiveThreads()).rejects.toThrow("threads offline");
    catalog.acceptFacts({ type: "thread-upserted", thread: thread("created") });

    await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(catalog.activeThreadsSnapshot()).toEqual([thread("created")]));
  });

  it("shares an open picker's full scan without paging the recent list", async () => {
    const listThreads = vi.fn(async (params: unknown) =>
      (params as { cursor?: string }).cursor
        ? { data: [thread("older")], nextCursor: null }
        : { data: [thread("recent")], nextCursor: "older" },
    );
    const catalog = catalogWithListHandler(listThreads);
    await catalog.fetchActiveThreads();
    const published = vi.fn();
    const search = catalog.watchActiveThreadSearch(published);
    expect(listThreads).toHaveBeenCalledOnce();

    await Promise.all([catalog.fetchActiveThreadSearch(), catalog.fetchActiveThreadSearch()]);
    await catalog.fetchActiveThreadSearch();
    expect(published.mock.lastCall?.[0].value).toEqual([thread("recent"), thread("older")]);
    expect(listThreads).toHaveBeenCalledTimes(3);
    expect(catalog.recentActiveThreadsSnapshot()).toEqual([thread("recent")]);
    expect(catalog.hasMoreActiveThreads()).toBe(true);
    search();
  });

  it("publishes a search-only source's archive even when the reopened picker receives a stale reply", async () => {
    const source = thread("source");
    const child = thread("child");
    const stale = deferred<readonly AppServerThread[]>();
    const fetchThreads = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([threadListRecord({ id: source.id })])
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValue([threadListRecord({ id: child.id })]);
    const { catalog } = threadCatalogFixture((archived) => (archived ? Promise.resolve([]) : fetchThreads(false)));
    await catalog.refreshArchivedThreads();
    const originalSearch = catalog.watchActiveThreadSearch(vi.fn());
    await catalog.fetchActiveThreadSearch();
    const publication = catalog.beginReplacement(source.id);
    originalSearch();

    publication.attach(child);
    const published = vi.fn();
    const reopened = catalog.watchActiveThreadSearch(published);
    const reading = catalog.fetchActiveThreadSearch().catch(() => undefined);
    await nextEventLoopTurn();
    expect(published.mock.lastCall?.[0].isFetching).toBe(true);
    publication.finish(true);
    expect(catalog.archivedThreadsSnapshot()).toMatchObject([{ ...source, archived: true }]);
    stale.resolve([threadListRecord({ id: source.id })]);
    await reading;
    await vi.waitFor(() => expect(published.mock.lastCall?.[0].value).toMatchObject([child]));
    reopened();
  });

  it("reopens the picker on fresh results without clearing an open Threads view", async () => {
    let latest = "original";
    const { catalog } = threadCatalogFixture(async () => [threadListRecord({ id: latest })]);
    const active = catalog.watchActiveThreads(() => {});
    try {
      await catalog.fetchActiveThreads();
      const first = catalog.watchActiveThreadSearch(() => {});
      await catalog.fetchActiveThreadSearch();
      first();
      latest = "new";
      const second = catalog.watchActiveThreadSearch(() => {});
      try {
        expect((await catalog.fetchActiveThreadSearch()).map(({ id }) => id)).toEqual(["new"]);
        expect(active.read().value?.map(({ id }) => id)).toEqual(["original"]);
      } finally {
        second();
      }
    } finally {
      active.close();
    }
  });

  it("retries an interrupted search after reconnecting the same picker", async () => {
    const fetchThreads = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([threadListRecord({ id: "child" })])
      .mockResolvedValue([threadListRecord({ id: "fresh" })]);
    const { catalog, scope } = threadCatalogFixture(fetchThreads);
    const fork = catalog.beginReplacement("source");
    const published = vi.fn();
    const search = catalog.watchActiveThreadSearch(published);
    const interrupted = catalog.fetchActiveThreadSearch();
    await nextEventLoopTurn();
    expect(published.mock.lastCall?.[0].isFetching).toBe(true);

    scope.invalidate();
    await expect(interrupted).rejects.toThrow();
    fork.finish(false);
    await catalog.fetchActiveThreadSearch();
    expect(published.mock.lastCall?.[0].value).toMatchObject([thread("fresh")]);
    search();
  });
});

function thread(id: string, archived = false): Thread {
  return panelThreadFixture({ id, archived });
}

function paginatedCatalogFixture() {
  const listThreads = vi
    .fn()
    .mockResolvedValueOnce({ data: [thread("first")], nextCursor: "page-2" })
    .mockResolvedValueOnce({ data: [thread("second")], nextCursor: null });
  return { catalog: catalogWithListHandler(listThreads), listThreads };
}

function catalogWithListHandler(list: (params: unknown) => Promise<unknown>) {
  return new ThreadCatalog(
    queryScopeWithHandlers({
      "thread/list": (params) =>
        (params as { sectionId?: string }).sectionId === BUILT_IN_PINNED_THREAD_SECTION_ID
          ? Promise.resolve({ data: [], nextCursor: null })
          : list(params),
    }),
  );
}

it.each([true, false])(
  "rechecks conflicting titles when archiving and retains the active title on failure (online: %s)",
  async (online) => {
    const row = (name: string) => threadListRecord({ id: "target", name });
    const read = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([row("active")])
      .mockResolvedValueOnce([row("search")]);
    if (online) read.mockResolvedValueOnce([row("confirmed")]);
    else read.mockRejectedValueOnce(new Error("offline"));
    const { catalog } = threadCatalogFixture(read);
    await catalog.refreshArchivedThreads();
    await catalog.fetchActiveThreads();
    await catalog.fetchActiveThreadSearch();
    catalog.acceptFacts({ type: "thread-archived", threadId: "target" });
    expect(catalog.archivedThreadsSnapshot()?.[0]?.name).toBe("active");
    await nextEventLoopTurn();
    expect(read).toHaveBeenLastCalledWith(true, null);
    expect(catalog.archivedThreadsSnapshot()?.[0]?.name).toBe(online ? "confirmed" : "active");
  },
);
