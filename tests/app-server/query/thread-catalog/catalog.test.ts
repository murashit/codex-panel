import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import type { ClientRequestParams } from "../../../../src/app-server/connection/rpc-messages";
import { BUILT_IN_PINNED_THREAD_SECTION_ID } from "../../../../src/app-server/protocol/thread";
import { ThreadCatalog } from "../../../../src/app-server/query/thread-catalog/thread-catalog";
import type { Thread } from "../../../../src/domain/threads/model";
import { deferred } from "../../../support/async";
import { panelThreadFixture } from "../../../support/panel-thread";
import { type ThreadListReader, threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";
import { pendingReply, queryScopeWithHandlers, replies, type Reply } from "../query-scope-fixture";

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
    const fetchThreads = replies<ThreadListReply>(listed("target", "cached"), new Error("offline"), listed("target", "refreshed"));
    const { catalog } = threadCatalogFixture(fetchThreads);
    await catalog.refreshActiveThreads();

    await expect(catalog.refreshActiveThreads()).rejects.toThrow("offline");
    catalog.acceptFacts({ type: "thread-renamed", threadId: "target", name: "from-event" });
    expect(catalog.activeThreadsSnapshot()?.[0]?.name).toBe("from-event");
    await expect(catalog.fetchActiveThreads()).resolves.toMatchObject([{ ...thread("target"), name: "refreshed" }]);
  });

  it("shares concurrent active thread refreshes within one resource identity", async () => {
    const fetchThreads = pendingReply(listed("shared"));
    const { catalog } = threadCatalogFixture(fetchThreads);

    const first = catalog.refreshActiveThreads();
    const second = catalog.refreshActiveThreads();
    await nextEventLoopTurn();

    expect(fetchThreads).toHaveBeenCalledOnce();
    fetchThreads.release();
    await Promise.all([first, second]);
    expect(catalog.activeThreadsSnapshot()).toMatchObject([thread("shared")]);
  });

  it("includes an unrelated next page even when the replacement is being created or archived", async () => {
    const source = thread("source");
    const child = thread("child");
    const older = thread("older");
    const { catalog, listThreads } = activePages(page([source], "older"), page([child, older]));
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
    const { catalog } = threadCatalogFixture(async () => listed("target"));
    await catalog.fetchActiveThreads();
    const finish = deferred();
    const read = pendingResume(catalog, "target", finish.promise);
    catalog.acceptFacts({ type, threadId: "target" });
    finish.resolve();
    await expect(read).resolves.toBeNull();
    expect(catalog.activeThreadsSnapshot()?.map((row) => row.id)).not.toContain("target");
    await expect(catalog.withResumePublication("target", async (publish) => publish(thread("target")))).resolves.toEqual(thread("target"));
  });

  it("orders resume publication against archive facts held for fork replacement", async () => {
    const { catalog } = threadCatalogFixture(async () => listed("source"));
    await catalog.fetchActiveThreads();
    const replacement = catalog.beginReplacement("source", "retry");
    const release = deferred();
    const resume = () => pendingResume(catalog, "source", release.promise);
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
    const { catalog } = threadCatalogFixture(async () => listed("archived"));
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
    expect(listThreads).toHaveBeenNthCalledWith(2, activeListRequest("page-2"));
  });

  it("loads every pinned thread before paginating unpinned history", async () => {
    const section = { id: BUILT_IN_PINNED_THREAD_SECTION_ID, name: "Pinned" };
    const pinned = (id: string) => ({ ...thread(id), section: { ...section } });
    const listThreads = vi.fn(async ({ sectionId, cursor }: ListParams) => {
      if (sectionId === section.id) {
        return cursor === "pinned-page-2" ? page([pinned("older-pinned")]) : page([pinned("pinned")], "pinned-page-2");
      }
      if (cursor === "page-2") return page([thread("older")]);
      return page([pinned("pinned"), { ...thread("recent"), recencyAt: 10 }], "page-2");
    });
    const catalog = new ThreadCatalog(queryScopeWithHandlers({ "thread/list": listThreads }));

    await catalog.refreshActiveThreads();
    const recent = [{ id: "pinned", isPinned: true }, { id: "older-pinned", isPinned: true }, { id: "recent" }];
    expect(catalog.activeThreadsSnapshot()).toMatchObject(recent);
    await catalog.loadMoreActiveThreads();
    expect(catalog.activeThreadsSnapshot()).toMatchObject([...recent, { id: "older" }]);
    expect(catalog.recentActiveThreadsSnapshot()?.map((thread) => thread.id)).toEqual(["pinned", "older-pinned", "recent"]);
    expect(listThreads).toHaveBeenCalledWith(expect.objectContaining({ sectionId: section.id }));
    expect(listThreads).toHaveBeenCalledWith(expect.objectContaining({ sectionId: section.id, cursor: "pinned-page-2" }));
    expect(listThreads).toHaveBeenCalledWith(expect.not.objectContaining({ sectionId: expect.anything() }));
    expect(listThreads).toHaveBeenCalledWith(expect.objectContaining({ cursor: "page-2" }));
  });

  it("moves an opened older thread to the front without discarding loaded history", async () => {
    const recent = { ...thread("recent"), recencyAt: 20 };
    const older = { ...thread("older"), recencyAt: 10 };
    const { catalog, listThreads } = activePages(page([recent], "page-2"), page([older]));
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
    const nextPage = pendingReply(page([thread("second")]));
    const { catalog, listThreads } = activePages(page([thread("first")], "page-2"), nextPage);
    await catalog.refreshActiveThreads();

    const first = catalog.loadMoreActiveThreads();
    const second = catalog.loadMoreActiveThreads();
    await nextEventLoopTurn();

    expect(listThreads).toHaveBeenCalledTimes(2);
    nextPage.release();
    await Promise.all([first, second]);
    expect(catalog.activeThreadsSnapshot()).toEqual([thread("first"), thread("second")]);
  });

  it("can open the Threads view before an earlier archived inventory request has returned", async () => {
    const archived = pendingReply(listed("filed"));
    const { catalog } = threadCatalogFixture(async (isArchived) => (isArchived ? archived() : listed("current")));
    const settings = catalog.refreshArchivedThreads();
    await nextEventLoopTurn();
    let active: string[] | undefined;
    const opening = catalog.fetchActiveThreads().then((rows) => {
      active = rows.map(({ id }) => id);
    });
    await nextEventLoopTurn();
    const availableBeforeArchiveReply = active;
    archived.release();
    await Promise.all([settings, opening]);
    expect(availableBeforeArchiveReply).toEqual(["current"]);
  });

  it("refreshes the active list without cancelling or waiting for a pending archived list", async () => {
    const archived = pendingReply(listed("filed"));
    const older = pendingReply(listed("stale"));
    let first = "old";
    const { catalog } = threadCatalogFixture(async (isArchived, cursor) => {
      if (isArchived) return archived();
      if (cursor) return older();
      return page(listed(first), "more");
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
    archived.release();
    older.release();
    await Promise.all([expansion, refresh]);
    expect(refreshedIndependently).toBe(true);
    expect(catalog.activeThreadsSnapshot()?.map((row) => row.id)).toEqual(["current"]);
    expect((await settings).map((row) => row.id)).toEqual(["filed"]);
  });

  it("does not append a stale load-more page after a newer first-page refresh", async () => {
    const oldPage = pendingReply(page([thread("old-second")]));
    const { catalog } = activePages(page([thread("old-first")], "old-page-2"), oldPage, page([thread("new-first")], "new-page-2"));
    await catalog.refreshActiveThreads();

    const loadMore = catalog.loadMoreActiveThreads();
    await nextEventLoopTurn();
    await catalog.refreshActiveThreads();
    oldPage.release();

    await loadMore;
    expect(catalog.activeThreadsSnapshot()).toEqual([thread("new-first")]);
    expect(catalog.hasMoreActiveThreads()).toBe(true);
  });

  it.each(["fork replacement", "deletion"])("finishes a requested page from the current cursor after a %s", async (action) => {
    const source = thread("source");
    const child = thread("child");
    const older = thread("older");
    const stale = pendingReply(page([source]));
    const currentPage = pendingReply(page([older]));
    let firstPage: Page = page([source], "before");
    const catalog = catalogWithListHandler(async ({ cursor, archived }) => {
      if (archived) return page([]);
      if (cursor === "before") return stale();
      return cursor === "after" ? currentPage() : firstPage;
    });
    await catalog.fetchActiveThreads();
    const replacement = action === "fork replacement" ? catalog.beginReplacement(source.id) : null;
    replacement?.attach(child);
    const loadMore = catalog.loadMoreActiveThreads();
    await nextEventLoopTurn();
    firstPage = page([child], "after");
    if (replacement) replacement.finish(true);
    else catalog.acceptFacts({ type: "thread-deleted", threadId: source.id });
    stale.release();
    await nextEventLoopTurn();
    catalog.acceptFacts({ type: replacement ? "thread-archived" : "thread-deleted", threadId: source.id });
    currentPage.release();
    await loadMore;

    expect(catalog.activeThreadsSnapshot()).toEqual([child, older]);
    expect(catalog.hasMoreActiveThreads()).toBe(false);
  });

  it("projects an exact event without preserving a synthetic page boundary", async () => {
    const { catalog, listThreads } = activePages(
      page([thread("old-first"), thread("old-second")], "page-2"),
      page([thread("new-first"), thread("old-first")], "page-2"),
    );
    await catalog.refreshActiveThreads();

    catalog.acceptFacts({ type: "thread-upserted", thread: thread("new-first") });
    expect(catalog.activeThreadsSnapshot()?.map((item) => item.id)).toEqual(["new-first", "old-first", "old-second"]);
    expect(listThreads).toHaveBeenCalledOnce();

    await catalog.refreshActiveThreads();

    expect(catalog.activeThreadsSnapshot()?.map((item) => item.id)).toEqual(["new-first", "old-first"]);
    expect(catalog.hasMoreActiveThreads()).toBe(true);
  });

  it("refreshes a structurally invalidated cursor chain before loading more", async () => {
    const { catalog, listThreads } = activePages(
      page([thread("old-first")], "old-page-2"),
      page([thread("event-thread")], "new-page-2"),
      page([thread("new-second")]),
    );
    await catalog.refreshActiveThreads();
    catalog.acceptFacts({ type: "thread-upserted", thread: thread("event-thread") });

    await catalog.loadMoreActiveThreads();
    expect(catalog.activeThreadsSnapshot()).toEqual([thread("event-thread"), thread("new-second")]);
    expect(listThreads).toHaveBeenNthCalledWith(3, activeListRequest("new-page-2"));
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
    const stale = pendingReply(listed("target", "stale"));
    const offline = new Error("offline");
    const read = replies(listed("target", "original"), stale, offline);
    const { catalog } = threadCatalogFixture(read);
    await catalog.fetchActiveThreads();
    const listener = vi.fn();
    const stop = catalog.observeActiveThreadsResult(listener);
    try {
      const refresh = catalog.refreshActiveThreads();
      await nextEventLoopTurn();
      catalog.acceptFacts({ type: "thread-renamed", threadId: "target", name: "confirmed" });
      stale.release();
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

  const target = (name: string) => ({ ...thread("target"), name });

  it("preserves an in-flight refresh after applying an exact event", async () => {
    const staleRead = pendingReply(page([target("stale")]));
    const { catalog, listThreads } = activePages(page([target("initial")]), staleRead, page([target("authoritative")]));
    await catalog.refreshActiveThreads();

    const refresh = catalog.refreshActiveThreads();
    await nextEventLoopTurn();
    catalog.acceptFacts({ type: "thread-renamed", threadId: "target", name: "from-event" });

    expect(catalog.activeThreadsSnapshot()?.[0]?.name).toBe("from-event");
    staleRead.release();
    await refresh;
    await vi.waitFor(() => expect(catalog.activeThreadsSnapshot()?.[0]?.name).toBe("authoritative"));
    expect(listThreads).toHaveBeenCalledTimes(3);
  });

  it("returns the refreshed rows to an initial reader interrupted by an exact event", async () => {
    const staleRead = pendingReply(page([target("stale")]));
    const current = [target("authoritative")];
    const currentRead = pendingReply(page([target("authoritative")]));
    const { catalog, listThreads } = activePages(staleRead, currentRead);

    const initial = catalog.fetchActiveThreads();
    await nextEventLoopTurn();
    catalog.acceptFacts({ type: "thread-renamed", threadId: "target", name: "from-event" });
    staleRead.release();

    await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(2));
    currentRead.release();
    await expect(initial).resolves.toEqual(current);
    expect(catalog.activeThreadsSnapshot()).toEqual(current);
  });

  it("refetches after an exact lifecycle fact arrives following an initial thread read failure", async () => {
    const { catalog, listThreads } = activePages(new Error("threads offline"), page([thread("created")]));

    await expect(catalog.refreshActiveThreads()).rejects.toThrow("threads offline");
    catalog.acceptFacts({ type: "thread-upserted", thread: thread("created") });

    await vi.waitFor(() => expect(listThreads).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(catalog.activeThreadsSnapshot()).toEqual([thread("created")]));
  });

  it("shares an open picker's full scan without paging the recent list", async () => {
    const listThreads = vi.fn(async ({ cursor }: ListParams) => (cursor ? page([thread("older")]) : page([thread("recent")], "older")));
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
    const stale = pendingReply(listed(source.id));
    const fetchThreads = replies(listed(source.id), stale).mockResolvedValue(listed(child.id));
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
    stale.release();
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
    const fetchThreads = vi.fn<ThreadListReader>().mockResolvedValueOnce(listed("child")).mockResolvedValue(listed("fresh"));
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

function listed(id: string, name: string | null = null) {
  return [threadListRecord({ id, name })];
}

function pendingResume(catalog: ThreadCatalog, id: string, release: Promise<void>) {
  return catalog.withResumePublication(id, async (publish) => {
    await release;
    return publish(thread(id));
  });
}

function thread(id: string, archived = false): Thread {
  return panelThreadFixture({ id, archived });
}

type ThreadListReply = Awaited<ReturnType<ThreadListReader>>;
type ListParams = ClientRequestParams<"thread/list">;
type Page = { data: Thread[]; nextCursor: string | null };

function page<T>(data: T[], nextCursor: string | null = null) {
  return { data, nextCursor };
}

function activeListRequest(cursor: string) {
  return { cwd: "/vault", cursor, archived: false, sortKey: "recency_at", sortDirection: "desc" };
}

function activePages(...pages: Reply<Page>[]) {
  const listThreads = replies<Page>(...pages);
  return { catalog: catalogWithListHandler(listThreads), listThreads };
}

function paginatedCatalogFixture() {
  return activePages(page([thread("first")], "page-2"), page([thread("second")]));
}

function catalogWithListHandler(list: (params: ListParams) => Promise<unknown>) {
  const scope = queryScopeWithHandlers({
    "thread/list": (params) => (params.sectionId === BUILT_IN_PINNED_THREAD_SECTION_ID ? Promise.resolve(page([])) : list(params)),
  });
  return new ThreadCatalog(scope);
}

it.each([true, false])(
  "rechecks conflicting titles when archiving and retains the active title on failure (online: %s)",
  async (online) => {
    const rows = (name: string) => listed("target", name);
    const read = replies<ThreadListReply>([], rows("active"), rows("search"), online ? rows("confirmed") : new Error("offline"));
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
