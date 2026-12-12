import { describe, expect, it, vi } from "vitest";
import { panelThreadFixture as thread } from "../../../support/panel-thread";
import { threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";

describe("thread replacement publication", () => {
  it("publishes a replacement across active, archived, and search inventories while unrelated rows stay current", async () => {
    const source = thread({ recencyAt: null, id: "source", updatedAt: 5 });
    const replacement = thread({ recencyAt: null, id: "replacement", preview: "Resumed fork", updatedAt: 6 });
    const other = thread({ recencyAt: null, id: "other" });
    let active = [threadListRecord({ id: source.id, updatedAt: source.updatedAt })];
    let archived: typeof active = [];
    const { catalog } = threadCatalogFixture(async (includeArchived) => (includeArchived ? archived : active));
    await Promise.all([catalog.fetchActiveThreads(), catalog.refreshArchivedThreads()]);
    const publication = catalog.beginReplacement(source.id);
    publication.attach({ ...replacement, preview: "" });
    catalog.acceptFacts({ type: "thread-upserted", thread: replacement });
    const frames: { visible: readonly string[]; selected: string | null }[] = [];
    const stop = catalog.observeActiveThreadsResult(({ value }) => {
      const rows = value ?? [];
      const visible = rows.map(({ id }) => id).filter((id) => id === source.id || id === replacement.id);
      frames.push({ visible, selected: catalog.visibleThreadId(rows, replacement.id) });
    });
    active = [
      threadListRecord({ id: replacement.id, preview: replacement.preview, updatedAt: replacement.updatedAt }),
      threadListRecord({ id: other.id }),
    ];
    archived = [threadListRecord({ id: source.id, updatedAt: source.updatedAt })];
    const search = catalog.watchActiveThreadSearch(vi.fn());
    await Promise.all([catalog.refreshActiveThreads(), catalog.refreshArchivedThreads()]);

    expect(catalog.recentActiveThreadsSnapshot()).toEqual([source, other]);
    expect(new Set(await catalog.fetchActiveThreadSearch())).toEqual(new Set([source, other]));
    expect(catalog.archivedThreadsSnapshot()).toEqual([]);
    expect(frames.at(-1)?.selected).toBe(source.id);

    publication.finish(true);
    catalog.acceptFacts({ type: "thread-archived", threadId: source.id });
    expect(catalog.activeThreadsSnapshot()).toEqual([replacement, other]);
    expect(catalog.archivedThreadsSnapshot()).toEqual([{ ...source, archived: true }]);
    expect(new Set(await catalog.fetchActiveThreadSearch())).toEqual(new Set([replacement, other]));
    expect(frames.at(-1)?.selected).toBe(replacement.id);
    for (const { visible, selected } of frames) expect(visible).toEqual([selected]);
    search();
    stop();
  });

  it("retains missing sources from loaded pages on refresh and from the full inventory only in search", async () => {
    let moved = false;
    const { catalog } = threadCatalogFixture(async (_, cursor) => {
      if (!cursor) return { data: [threadListRecord({ id: "recent" })], nextCursor: "older" };
      if (moved) return [threadListRecord({ id: "other" })];
      if (cursor === "older") return { data: [threadListRecord({ id: "loaded" })], nextCursor: "last" };
      return [threadListRecord({ id: "search-only" })];
    });
    await catalog.fetchActiveThreads();
    await catalog.loadMoreActiveThreads();
    const closeSearch = catalog.watchActiveThreadSearch(vi.fn());
    await catalog.fetchActiveThreadSearch();
    const loaded = catalog.beginReplacement("loaded");
    const searched = catalog.beginReplacement("search-only");
    loaded.attach(thread({ id: "loaded-child" }));
    searched.attach(thread({ id: "searched-child" }));
    closeSearch();

    moved = true;
    await catalog.refreshActiveThreads();
    expect(
      catalog
        .activeThreadsSnapshot()
        ?.map(({ id }) => id)
        .sort(),
    ).toEqual(["loaded", "other", "recent"]);
    expect((await catalog.fetchActiveThreadSearch()).map(({ id }) => id).sort()).toEqual(["loaded", "other", "recent", "search-only"]);
    loaded.finish(false);
    searched.finish(false);
  });

  it("publishes an archive accepted on retry before its notification arrives", async () => {
    const source = thread({ recencyAt: null, id: "source" });
    const child = thread({ recencyAt: null, id: "replacement" });
    let active = [threadListRecord({ id: source.id, updatedAt: source.updatedAt })];
    const { catalog } = threadCatalogFixture(async () => active);
    await catalog.fetchActiveThreads();
    const replacement = catalog.beginReplacement(source.id);
    replacement.attach(child);
    replacement.finish(false);
    active = [threadListRecord({ id: child.id }), threadListRecord({ id: source.id })];
    const retry = catalog.beginReplacement(source.id, "retry");
    await catalog.refreshActiveThreads();
    expect(catalog.activeThreadsSnapshot()).toEqual([child, source]);
    retry.finish(true);
    expect(catalog.activeThreadsSnapshot()).toEqual([child]);
  });

  it("rejects overlap, publishes unrelated facts immediately, and releases a creation that did not start", async () => {
    const { catalog } = threadCatalogFixture(async () => [threadListRecord({ id: "source" }), threadListRecord({ id: "other" })]);
    await catalog.fetchActiveThreads();
    const replacement = catalog.beginReplacement("source");
    expect(() => catalog.beginReplacement("source")).toThrow("already in progress");
    catalog.acceptFacts({ type: "thread-renamed", threadId: "other", name: "Other renamed" });
    catalog.acceptFacts({ type: "thread-renamed", threadId: "source", name: "Source renamed" });
    expect(catalog.activeThreadsSnapshot()?.map((item) => item.name)).toEqual([null, "Other renamed"]);
    replacement.finish(false);
    expect(catalog.activeThreadsSnapshot()?.map((item) => item.name)).toEqual(["Source renamed", "Other renamed"]);
  });

  it("allows a new child after a conflicting attach and publishes it only once", () => {
    const published = vi.fn();
    const { catalog } = threadCatalogFixture(async () => [], { onPublishedFacts: published });
    const publication = catalog.beginReplacement("source");
    const child = thread({ id: "child" });
    expect(() => publication.attach(thread({ id: "source" }))).toThrow("already in progress");
    publication.attach(child);
    expect(() => publication.attach(thread({ id: "other" }))).toThrow("already attached");
    publication.finish(false);
    expect(() => publication.attach(child)).toThrow("already finished");
    publication.finish(true);
    expect(published).toHaveBeenCalledExactlyOnceWith([{ type: "thread-upserted", thread: child }]);
  });

  it("preserves observed source lifecycle order", async () => {
    const published = vi.fn();
    const { catalog } = threadCatalogFixture(async () => [], { onPublishedFacts: published });
    const replacement = catalog.beginReplacement("source");
    replacement.attach(thread({ id: "replacement" }));
    catalog.acceptFacts({ type: "thread-archived", threadId: "source" });
    catalog.acceptFacts({ type: "thread-unarchived", threadId: "source" });
    replacement.finish(true);
    expect(published).toHaveBeenCalledExactlyOnceWith([
      { type: "thread-upserted", thread: thread({ id: "replacement" }) },
      { type: "thread-archived", threadId: "source" },
      { type: "thread-unarchived", threadId: "source" },
    ]);
  });

  it("releases only the affected publication when a listener reenters the catalog", async () => {
    const published = vi.fn();
    let active = [threadListRecord({ id: "source" }), threadListRecord({ id: "other" })];
    const { catalog } = threadCatalogFixture(async () => active, { onPublishedFacts: published });
    await catalog.fetchActiveThreads();
    const first = catalog.beginReplacement("source");
    const second = catalog.beginReplacement("other");
    const replacement = thread({ id: "replacement" });
    const otherChild = thread({ id: "other-child" });
    active = [threadListRecord({ id: replacement.id }), threadListRecord({ id: otherChild.id })];
    first.attach(replacement);
    second.attach(otherChild);
    published.mockImplementationOnce(() => {
      first.finish(true);
      catalog.acceptFacts({ type: "thread-renamed", threadId: "replacement", name: "Renamed" });
      catalog.acceptFacts({ type: "thread-renamed", threadId: "other", name: "Other renamed" });
      expect(() => catalog.beginReplacement("source")).toThrow("already in progress");
    });

    first.finish(true);
    expect(catalog.activeThreadsSnapshot()?.find((item) => item.id === "replacement")?.name).toBe("Renamed");
    const otherRename = { type: "thread-renamed", threadId: "other", name: "Other renamed" };
    expect(published).not.toHaveBeenCalledWith(expect.arrayContaining([otherRename]));
    const search = catalog.watchActiveThreadSearch(vi.fn());
    expect((await catalog.fetchActiveThreadSearch()).map(({ id }) => id).sort()).toEqual(["other", "replacement"]);
    search();
    second.finish(false);
    expect(published).toHaveBeenLastCalledWith([{ type: "thread-upserted", thread: otherChild }, otherRename]);
  });

  it("retires late facts and completion with its execution scope", () => {
    const published = vi.fn();
    const { catalog, scope } = threadCatalogFixture(async () => [], { onPublishedFacts: published });
    const replacement = catalog.beginReplacement("source");
    replacement.attach(thread({ id: "replacement" }));
    scope.dispose();
    expect(() => replacement.finish(true)).not.toThrow();
    catalog.acceptFacts({ type: "thread-renamed", threadId: "replacement", name: "Late" });
    expect(published).not.toHaveBeenCalled();
    expect(catalog.activeThreadsSnapshot()).toBeNull();
  });
});
