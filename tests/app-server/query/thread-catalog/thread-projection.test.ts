import { describe, expect, it, vi } from "vitest";
import { panelThreadFixture } from "../../../support/panel-thread";
import { threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";

describe("thread catalog lifecycle notifications", () => {
  it("carries the latest row between lists when creation, pinning and archive facts arrive together", async () => {
    const { catalog } = threadCatalogFixture(async (archived) => (archived ? [] : [threadListRecord({ id: "source" })]));
    await catalog.refreshActiveThreads();
    const original = catalog.activeThreadsSnapshot();
    const archivedBefore = await catalog.refreshArchivedThreads();

    catalog.facts.applyBatch([
      { type: "thread-upserted", thread: panelThreadFixture({ id: "child" }) },
      { type: "thread-pinned", threadId: "child", isPinned: true },
      { type: "thread-archived", threadId: "child" },
      { type: "thread-renamed", threadId: "child", name: "Archived title" },
    ]);
    expect(catalog.activeThreadsSnapshot()).toMatchObject([{ id: "source" }]);
    expect(catalog.archivedThreadsSnapshot()).toMatchObject([{ id: "child", archived: true, isPinned: true, name: "Archived title" }]);

    catalog.facts.applyBatch([
      { type: "thread-pinned", threadId: "child", isPinned: false },
      { type: "thread-unarchived", threadId: "child" },
    ]);
    expect(catalog.archivedThreadsSnapshot()).toEqual([]);
    expect(catalog.activeThreadsSnapshot()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "source" }),
        expect.objectContaining({ id: "child", archived: false, isPinned: false, name: "Archived title" }),
      ]),
    );
    expect(original).toMatchObject([{ id: "source" }]);
    expect(archivedBefore).toEqual([]);
  });

  it("keeps ephemeral and subagent creations out of the visible catalog", async () => {
    const { catalog } = threadCatalogFixture(async () => []);
    await catalog.refreshActiveThreads();
    catalog.facts.applyBatch([
      { type: "thread-upserted", thread: panelThreadFixture({ id: "side", ephemeral: true }) },
      { type: "thread-upserted", thread: panelThreadFixture({ id: "child", provenance: { kind: "subagent", parentThreadId: "parent" } }) },
    ]);
    expect(catalog.activeThreadsSnapshot()).toEqual([]);
  });

  it.each(["thread-archived", "thread-unarchived"] as const)(
    "recovers the destination row from the server after %s for an unknown id",
    async (type) => {
      const archived = type === "thread-archived";
      let moved = false;
      const { catalog } = threadCatalogFixture(async (listIsArchived) =>
        moved && listIsArchived === archived ? [threadListRecord({ id: "unknown", name: "Recovered" })] : [],
      );
      await Promise.all([catalog.refreshActiveThreads(), catalog.refreshArchivedThreads()]);
      moved = true;
      catalog.facts.apply({ type, threadId: "unknown" });
      await vi.waitFor(() => {
        const destination = archived ? catalog.archivedThreadsSnapshot() : catalog.activeThreadsSnapshot();
        expect(destination).toMatchObject([{ id: "unknown", name: "Recovered", archived }]);
      });
      expect(archived ? catalog.activeThreadsSnapshot() : catalog.archivedThreadsSnapshot()).toEqual([]);
    },
  );
});
