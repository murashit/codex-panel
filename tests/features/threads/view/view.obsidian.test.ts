// @vitest-environment jsdom
import { signal } from "@preact/signals";
import { act } from "preact/test-utils";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { BUILT_IN_PINNED_THREAD_SECTION_ID } from "../../../../src/app-server/protocol/thread";
import { type PanelThreadActivity, threadListActivity } from "../../../../src/domain/threads/activity";
import type { Thread } from "../../../../src/domain/threads/model";
import { expectPresent } from "../../../support/expect-present";
import type { ThreadTitleContext } from "../../../../src/domain/threads/title";
import type { ThreadsViewHost } from "../../../../src/features/threads/view/session";
import type { CodexThreadsView } from "../../../../src/features/threads/view/view.obsidian";
import type { ArchiveThreadResult } from "../../../../src/features/threads/workflows/thread-mutation-commands";
import { notices, Scope } from "../../../mocks/obsidian";
import { deferred, waitForAsyncWork } from "../../../support/async";
import { mountAuthoredStyles } from "../../../support/authored-styles";
import { changeInputValue, installObsidianDomShims } from "../../../support/dom";
import { panelThreadFixture } from "../../../support/panel-thread";
import { type ThreadListReader, threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";
import { threadMutationCommandsMock } from "../../../support/thread-mutations";
import { setupView, threadsHost, threadsView, titlePortFixture } from "./view.fixture";

installObsidianDomShims();

describe("CodexThreadsView", () => {
  setupView();
  it("navigates the sidebar from its view scope without adding Tab stops", async () => {
    mountAuthoredStyles();
    const theme = document.createElement("style");
    theme.textContent = "body { --interactive-accent: blue; --background-modifier-border-focus: green; }";
    document.head.append(theme);
    onTestFinished(() => theme.remove());
    const host = threadsHost({
      threadCatalog: threadCatalogFixture(async () => [threadListRecord({ id: "one" }), threadListRecord({ id: "two" })]).catalog,
    });
    const view = await threadsView(host);
    const root = view.containerEl;
    document.body.append(root);
    await vi.waitFor(() => expect(root.querySelectorAll(".codex-panel-threads__row-main")).toHaveLength(2));
    const [first, second] = root.querySelectorAll(".codex-panel-threads__row-main");
    expect([...root.querySelectorAll("*")].filter((el) => el instanceof HTMLElement && el.tabIndex >= 0)).toEqual([]);
    expect(first?.tagName).toBe("DIV");
    const press = (key: string) => Scope.press(view.scope, key);
    press("ArrowDown");
    expect(document.activeElement).toBe(first);
    press("ArrowDown");
    expect(document.activeElement).toBe(second);
    const row = expectPresent(second?.parentElement);
    expect(getComputedStyle(row).boxShadow).toContain("rgb(0, 128, 0)");
    expect(getComputedStyle(expectPresent(second)).outlineStyle).toBe("none");
    press("Enter");
    expect(host.openThreadInAvailableView).toHaveBeenCalledExactlyOnceWith("two");
    press("ArrowRight");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Rename thread");
    press("ArrowLeft");
    expect(document.activeElement).toBe(second);
    press("F2");
    const input = root.querySelector("input");
    expect(input).not.toBeNull();
    expect(getComputedStyle(row).boxShadow).toContain("rgb(0, 0, 255)");
    press("ArrowUp");
    expect(document.activeElement).toBe(input);
    press("Escape");
    expect(document.activeElement).toBe(second);
    press("F2");
    press("Enter");
    await vi.waitFor(() => expect(root.querySelector("input")).toBeNull());
    expect(getComputedStyle(row).boxShadow).toContain("rgb(0, 128, 0)");
    expect(document.activeElement).toBe(second);
    press("ArrowRight");
    press("ArrowRight");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Archive thread");
    (document.activeElement as HTMLElement).click();
    expect(root.querySelector(".codex-panel__archive-confirm")).not.toBeNull();
    press("Escape");
    expect(root.querySelector(".codex-panel__archive-confirm")).toBeNull();
    expect(document.activeElement).toBe(second);
    expect(host.openThreadInAvailableView).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("enters the sidebar from the workspace with threads available: %s", async (available) => {
    const host = threadsHost({
      threadCatalog: threadCatalogFixture(async () => (available ? [threadListRecord({ id: "first" })] : [])).catalog,
    });
    const view = await threadsView(host);
    document.body.append(view.containerEl);
    await view.refresh();
    Scope.press(view.scope, "Enter");
    expect(vi.mocked(host.openThreadInAvailableView).mock.calls).toEqual(available ? [["first"]] : []);
    Scope.press(view.scope, "Home");
    expect(document.activeElement).toBe(
      expectPresent(view.containerEl.querySelector(available ? ".codex-panel-threads__row-main" : '[aria-label="Open new panel"]')),
    );
  });

  it.each(["thread", "new-panel"])("reports %s navigation failure only while the view is open", async (target) => {
    const pending = deferred();
    const navigate = vi.fn().mockRejectedValueOnce(new Error("Could not open panel")).mockReturnValueOnce(pending.promise);
    const host = threadsHost(target === "thread" ? { openThreadInAvailableView: navigate } : { openNewPanel: navigate });
    const view = await threadsView(host);
    await view.refresh();
    const selector = target === "thread" ? ".codex-panel-threads__row-main" : '[aria-label="Open new panel"]';
    view.containerEl.querySelector<HTMLElement>(selector)?.click();
    await waitForAsyncWork(() => {
      expect(notices).toEqual(["Could not open panel"]);
    });
    view.containerEl.querySelector<HTMLElement>(selector)?.click();
    await waitForAsyncWork(() => expect(navigate).toHaveBeenCalledTimes(2));
    await view.onClose();
    await act(async () => pending.reject(new Error("Closed view navigation failed")));
    expect(notices).toEqual(["Could not open panel"]);
  });

  it("keeps the view closed when an outstanding refresh delivers a late thread", async () => {
    const pending = deferred<ReturnType<typeof threadListRecord>[]>();
    const { catalog } = threadCatalogFixture(() => pending.promise);
    const view = await threadsView(threadsHost({ threadCatalog: catalog }));
    const refresh = view.refresh();
    await vi.waitFor(() => expect(view.containerEl.querySelector('[role="status"]')?.textContent).toBe("Loading threads..."));
    expect(view.containerEl.textContent).not.toContain("No threads");

    await view.onClose();
    pending.resolve([threadListRecord({ id: "late", preview: "Late thread" })]);
    await refresh;
    expect(view.containerEl.childElementCount).toBe(0);
  });

  it.each([{ titles: [] }, { titles: ["First thread"] }])(
    "distinguishes a pending first list reply from a settled result: $titles",
    async ({ titles }) => {
      const first = deferred<ReturnType<typeof threadListRecord>[]>();
      const { catalog } = threadCatalogFixture(() => first.promise);
      const view = await threadsView(threadsHost({ threadCatalog: catalog }));
      const root = view.containerEl;
      const rows = () => [...root.querySelectorAll(".codex-panel-threads__row-title")].map((row) => row.textContent);
      expect(root.querySelector('[role="status"]')?.textContent).toMatch(/loading/i);
      expect(root.querySelector(".codex-panel-threads__empty")).toBeNull();
      expect(rows()).toEqual([]);
      await act(async () => {
        first.resolve(titles.map((name, index) => threadListRecord({ id: String(index), name })));
      });
      await vi.waitFor(() => {
        expect(root.querySelector('[role="status"]')).toBeNull();
        expect(!!root.querySelector(".codex-panel-threads__empty")).toBe(titles.length === 0);
        expect(rows()).toEqual(titles);
      });
    },
  );

  it("shows an initial list failure and recovers when Refresh is clicked", async () => {
    const read = vi
      .fn<ThreadListReader>()
      .mockRejectedValueOnce(new Error("Codex app-server stopped."))
      .mockResolvedValue([threadListRecord({ id: "recovered", preview: "Recovered thread" })]);
    const { catalog } = threadCatalogFixture(read);
    const view = await threadsView(threadsHost({ threadCatalog: catalog }));

    await vi.waitFor(() => expect(view.containerEl.querySelector('[role="status"]')?.textContent).toBe("Codex app-server stopped."));
    expect(view.containerEl.querySelector(".codex-panel-threads__empty")).toBeNull();

    view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Refresh threads"]')?.click();
    await vi.waitFor(() => expect(view.containerEl.querySelector(".codex-panel-threads__row-title")?.textContent).toBe("Recovered thread"));
    expect(view.containerEl.querySelector('[role="status"]')).toBeNull();
  });

  it("keeps existing threads and notifies when an explicit refresh fails", async () => {
    const read = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([threadListRecord({ id: "cached", preview: "Cached thread" })])
      .mockRejectedValueOnce(new Error("Refresh failed."));
    const { catalog } = threadCatalogFixture(read);
    const view = await threadsView(threadsHost({ threadCatalog: catalog }));
    await vi.waitFor(() => expect(view.containerEl.textContent).toContain("Cached thread"));
    view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Refresh threads"]')?.click();
    await vi.waitFor(() => expect(notices).toContain("Refresh failed."));
    expect(view.containerEl.textContent).toContain("Cached thread");
    expect(view.containerEl.querySelector(".codex-panel-threads__status")).toBeNull();
  });

  it("renders fetched pinned and recent threads in catalog order and excludes subagents", async () => {
    const pinned = threadListRecord({
      id: "pinned",
      preview: "Pinned thread",
      section: { id: BUILT_IN_PINNED_THREAD_SECTION_ID, name: "Pinned", appearance: null },
    });
    const { catalog } = threadCatalogFixture(
      async () => [
        threadListRecord({ id: "updated-newer", preview: "Updated newer", updatedAt: 20, recencyAt: 10 }),
        threadListRecord({ id: "child", preview: "Child", parentThreadId: "recent" }),
        threadListRecord({ id: "recent", preview: "Recent activity", updatedAt: 10, recencyAt: 30 }),
      ],
      { pinned: [pinned] },
    );
    const host = threadsHost({ threadCatalog: catalog });
    const view = await threadsView(host);
    await view.refresh();

    expect(
      [...view.containerEl.querySelectorAll<HTMLElement>(".codex-panel-threads__row-title")].map((title) => title.textContent),
    ).toEqual(["Pinned thread", "Recent activity", "Updated newer"]);
    const unpin = view.containerEl.querySelector<HTMLButtonElement>('.codex-panel-threads__row [aria-label="Unpin thread"]:last-child');
    expect(unpin?.getAttribute("aria-pressed")).toBe("true");
    unpin?.click();
    expect(host.threadMutations.setThreadPinned).toHaveBeenCalledExactlyOnceWith("pinned", false);
    expect(view.containerEl.querySelectorAll(".codex-panel-threads__group-divider")).toHaveLength(1);
  });

  it("changes the primary action on an open archive confirmation when the preference changes", async () => {
    const archiveExportEnabled = signal(false);
    const view = await threadsView(threadsHost({ settings: () => ({ archiveExportEnabled: archiveExportEnabled.value }) }));
    await view.refresh();
    document.body.append(view.containerEl);
    view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Archive thread"]')?.focus();
    openArchiveConfirmation(view);
    const confirmation = expectPresent(view.containerEl.querySelector<HTMLButtonElement>(".codex-panel-threads__archive-default"));
    expect(document.activeElement).toBe(confirmation);
    const heldEnter = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    confirmation.dispatchEvent(heldEnter);
    expect(heldEnter.defaultPrevented).toBe(true);
    const primary = () => view.containerEl.querySelector(".codex-panel-threads__archive-default")?.getAttribute("aria-label");
    expect(primary()).toBe("Archive thread without saving");
    void act(() => {
      archiveExportEnabled.value = true;
    });
    expect(primary()).toBe("Save and archive thread");
  });

  it("keeps archive confirmation through title pointerdown, then clears it before navigation", async () => {
    const opened = deferred();
    const archiveThread = vi
      .fn<ThreadsViewHost["threadMutations"]["archiveThread"]>()
      .mockResolvedValue({ kind: "archived", exportedPath: null });
    let archiveConfirmVisibleWhenOpening: boolean | null = null;
    let view!: Awaited<ReturnType<typeof threadsView>>;
    const openThreadInAvailableView = vi.fn(() => {
      archiveConfirmVisibleWhenOpening = view.containerEl.querySelector(".codex-panel__archive-confirm") !== null;
      return opened.promise;
    });

    view = await threadsView(threadsHost({ openThreadInAvailableView, threadMutations: threadMutationCommandsMock({ archiveThread }) }));
    document.body.append(view.containerEl);

    try {
      await view.refresh();
      openArchiveConfirmation(view);
      expect(archiveThread).not.toHaveBeenCalled();
      const title = view.containerEl.querySelector<HTMLElement>(".codex-panel-threads__row-title");
      expect(title).not.toBeNull();
      if (!title) return;

      title.parentElement?.focus();
      expect(document.activeElement).toBe(title.parentElement);
      const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
      title.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(document.body);
      expect(view.containerEl.querySelector(".codex-panel__archive-confirm")).not.toBeNull();
      title.click();

      expect(openThreadInAvailableView).toHaveBeenCalledExactlyOnceWith("thread");
      expect(archiveConfirmVisibleWhenOpening).toBe(false);
      expect(view.containerEl.querySelector(".codex-panel__archive-confirm")).toBeNull();

      openArchiveConfirmation(view);
      void act(() => {
        document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      });
      expect(view.containerEl.querySelector(".codex-panel__archive-confirm")).toBeNull();

      openArchiveConfirmation(view);
      const archiveWithoutSaving = view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Archive thread without saving"]');
      expect(archiveWithoutSaving).not.toBeNull();
      if (!archiveWithoutSaving) return;
      archiveWithoutSaving.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      expect(view.containerEl.querySelector(".codex-panel__archive-confirm")).not.toBeNull();
      archiveWithoutSaving.click();

      await waitForAsyncWork(() => expect(archiveThread).toHaveBeenCalledWith("thread", { saveMarkdown: false }));
      expect(openThreadInAvailableView).toHaveBeenCalledOnce();
    } finally {
      opened.resolve(undefined);
      await view.onClose();
      view.containerEl.remove();
    }
  });

  it.each([false, true])("loads a requested next page with an empty first page: %s", async (empty) => {
    const firstPage = empty ? [] : [threadListRecord({ id: "first", preview: "First page" })];
    const next = deferred<ReturnType<typeof threadListRecord>[]>();
    const { catalog } = threadCatalogFixture(async (_archived, cursor) => {
      if (cursor === "more") return next.promise;
      return { data: firstPage, nextCursor: "more" };
    });
    const view = await threadsView(threadsHost({ threadCatalog: catalog }));

    const loadMore = () => view.containerEl.querySelector<HTMLButtonElement>(".codex-panel-threads__load-more");
    await vi.waitFor(() => expect(loadMore()?.textContent).toBe("Load more threads"));
    expect(view.containerEl.textContent).not.toContain("No threads");
    document.body.append(view.containerEl);
    Scope.press(view.scope, "End");
    expect(document.activeElement).toBe(loadMore());
    loadMore()?.click();
    await vi.waitFor(() => expect(loadMore()?.disabled).toBe(true));
    expect(document.activeElement).toBe(
      view.containerEl.querySelector(empty ? '[aria-label="Open new panel"]' : ".codex-panel-threads__row-main"),
    );
    next.resolve([threadListRecord({ id: "second", preview: "Second page" })]);
    await vi.waitFor(() => expect(view.containerEl.textContent).toContain("Second page"));
    expect(Array.from(view.containerEl.querySelectorAll(".codex-panel-threads__row-title"), (el) => el.textContent)).toEqual(
      empty ? ["Second page"] : ["First page", "Second page"],
    );
    expect(loadMore()).toBeNull();
  });

  it("disables expansion of cached rows while the shared catalog refreshes", async () => {
    const firstPage = { data: [threadListRecord({ id: "cached", name: "Cached thread" })], nextCursor: "more" };
    const fresh = deferred<typeof firstPage>();
    const read = vi.fn<ThreadListReader>().mockResolvedValueOnce(firstPage).mockReturnValue(fresh.promise);
    const { catalog } = threadCatalogFixture(read);
    await catalog.fetchActiveThreads();
    const view = await threadsView(threadsHost({ threadCatalog: catalog }));
    const loadMore = () => view.containerEl.querySelector<HTMLButtonElement>(".codex-panel-threads__load-more");
    await vi.waitFor(() => expect(loadMore()?.disabled).toBe(true));
    expect(view.containerEl.textContent).toContain("Cached thread");
    expect(loadMore()?.textContent).toBe("Load more threads");
    fresh.resolve(firstPage);
    await vi.waitFor(() => expect(loadMore()?.disabled).toBe(false));
  });

  it("keeps the current page and lets the user retry a failed expansion", async () => {
    const first = threadListRecord({ id: "first", preview: "First page" });
    const next = vi.fn<ThreadListReader>().mockRejectedValueOnce(new Error("Load more failed.")).mockResolvedValue([]);
    const { catalog } = threadCatalogFixture(async (archived, cursor) =>
      cursor === "more" ? next(archived, cursor) : { data: [first], nextCursor: "more" },
    );
    const view = await threadsView(threadsHost({ threadCatalog: catalog }));
    const loadMore = () => view.containerEl.querySelector<HTMLButtonElement>(".codex-panel-threads__load-more");
    await vi.waitFor(() => expect(loadMore()?.disabled).toBe(false));
    loadMore()?.click();
    await vi.waitFor(() => expect(notices).toContain("Load more failed."));
    expect(view.containerEl.textContent).toContain("First page");
    expect(view.containerEl.querySelector('[role="status"]')).toBeNull();
    loadMore()?.click();
    await vi.waitFor(() => expect(loadMore()).toBeNull());
  });

  it("lets a completed archive settle after the threads view closes", async () => {
    mountAuthoredStyles();
    const archived = deferred<ArchiveThreadResult>();
    const activity = signal(threadListActivity([]));
    const archiveThread = vi.fn<ThreadsViewHost["threadMutations"]["archiveThread"]>((threadId) => {
      activity.value = threadListActivity([], [threadId]);
      return archived.promise;
    });

    const view = await threadsView(
      threadsHost({
        threadActivity: activity,
        threadMutations: threadMutationCommandsMock({ archiveThread }),
      }),
    );
    document.body.append(view.containerEl);

    await view.refresh();
    openArchiveConfirmation(view);
    moveOutsideThreadsView();
    expectExposedThreadActions(view);
    view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Save and archive thread"]')?.click();
    await waitForAsyncWork(() => expect(archiveThread).toHaveBeenCalledWith("thread", { saveMarkdown: true }));
    moveOutsideThreadsView();
    expectExposedThreadActions(view);
    await vi.waitFor(() =>
      expect(view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Save and archive thread"]')?.disabled).toBe(true),
    );
    expect(view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Archive thread without saving"]')?.disabled).toBe(true);
    view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Save and archive thread"]')?.click();
    expect(archiveThread).toHaveBeenCalledOnce();

    await view.onClose();
    archived.resolve({ kind: "archived", exportedPath: "Codex Archives/thread.md" });
    await archived.promise;
    expect(notices).toEqual([]);
    expect(view.containerEl.childElementCount).toBe(0);
  });

  it.each([
    { panel: { pending: true, unread: true }, status: "pending", blocked: true },
    { panel: { pending: true, turnBusy: true, unread: true }, status: "pending", blocked: true },
    { panel: { turnBusy: true, unread: true }, status: "running", blocked: true },
    { panel: { lastFocused: true, unread: true }, status: "unread", blocked: false },
    { panel: {}, status: "open", blocked: false },
    { panel: { threadId: null, turnBusy: true }, status: null, blocked: false },
  ])("renders $panel with status $status and archive blocked=$blocked", async ({ panel, status, blocked }) => {
    const activity = signal(
      threadListActivity([{ threadId: "thread", lastFocused: false, pending: false, turnBusy: false, unread: false, ...panel }]),
    );
    const view = await threadsView(threadsHost({ threadActivity: activity }));
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("Thread preview"));

    const row = view.containerEl.querySelector(".codex-panel-threads__row-main");
    const statuses = ["pending", "running", "unread", "open"].filter((name) =>
      row?.classList.contains(`codex-panel-threads__row--${name}`),
    );
    expect(statuses).toEqual(status ? [status] : []);
    expect(view.containerEl.querySelector(".is-selected") !== null).toBe(panel.lastFocused === true);
    const archive = view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Archive thread"]');
    expect(archive?.disabled).toBe(blocked);
    void act(() => {
      archive?.click();
    });
    expect(view.containerEl.querySelector('[aria-label="Archive thread without saving"]') !== null).toBe(!blocked);
  });

  it("keeps replacement panel activity on a visible row while the catalog observer is delayed", async () => {
    const source = threadFixture({ id: "source", preview: "Source" });
    const replacement = threadFixture({ id: "replacement", preview: "Replacement" });
    let serverThreads = [threadListRecord({ id: source.id, preview: source.preview })];
    const { catalog } = threadCatalogFixture(async (archived) => (archived ? [] : serverThreads));
    await catalog.fetchActiveThreads();
    let activities: readonly PanelThreadActivity[] = [
      { threadId: "source", lastFocused: true, pending: false, turnBusy: false, unread: false },
    ];
    let held: (() => void)[] | null = [];
    const activity = signal(threadListActivity(activities));
    const pending = catalog.beginReplacement("source");
    pending.attach(replacement);
    const view = await threadsView(
      threadsHost({
        threadCatalog: {
          visibleThreadId: (threads, id) => catalog.visibleThreadId(threads, id),
          refreshActiveThreads: () => catalog.refreshActiveThreads(),
          loadMoreActiveThreads: () => catalog.loadMoreActiveThreads(),
          watchActiveThreads: (changed) =>
            catalog.watchActiveThreads(() => {
              if (held) held.push(changed);
              else changed();
            }),
        },
        threadActivity: activity,
      }),
    );

    const expectActiveRow = (title: string) => {
      const rows = view.containerEl.querySelectorAll(".codex-panel-threads__row");
      expect(rows).toHaveLength(1);
      expect(rows[0]?.querySelector(".codex-panel-threads__row--selected.codex-panel-threads__row--running")?.textContent).toBe(title);
    };

    activities = [{ threadId: "replacement", lastFocused: true, pending: false, turnBusy: true, unread: false }];
    activity.value = threadListActivity(activities);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expectActiveRow("Source");
    expect(view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Archive thread"]')?.disabled).toBe(false);

    serverThreads = [threadListRecord({ id: replacement.id, preview: replacement.preview })];
    activity.value = threadListActivity(activities);
    pending.finish(true);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expectActiveRow("Replacement");
    expect(view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Archive thread"]')?.disabled).toBe(true);

    expect(held.length).toBeGreaterThan(0);
    for (const notify of held) notify();
    held = null;
    expectActiveRow("Replacement");

    void act(() => {
      catalog.acceptFacts({ type: "thread-renamed", threadId: replacement.id, name: "Renamed" });
    });
    await waitForAsyncWork(() => expectActiveRow("Renamed"));
  });

  it("retires pending row edits and confirmation only when the thread is known to be unavailable", async () => {
    const thread = threadListRecord({ id: "thread", preview: "Thread" });
    let rows = [thread];
    const { catalog } = threadCatalogFixture(async () => rows);
    const generated = deferred<string | null>();
    const titlePort = titlePortFixture();
    titlePort.persistedContext.mockResolvedValue({ userRequest: "Question", assistantResponse: "Answer" });
    titlePort.generateTitle.mockReturnValue(generated.promise);
    const view = await threadsView(threadsHost({ threadCatalog: catalog, threadTitlePort: titlePort }));
    await openRenameEditor(view);
    await startAutoName(view);
    const signal = titlePort.generateTitle.mock.calls[0]?.[1];
    rows = [];
    await view.refresh();
    view.applyThreadUnavailable("other");
    expect(signal?.aborted).toBe(false);

    view.applyThreadUnavailable(thread.id);
    expect(signal?.aborted).toBe(true);
    generated.resolve("Late name");
    rows = [thread];
    await view.refresh();
    expect(view.containerEl.querySelector(".codex-panel-threads__rename-input")).toBeNull();

    openArchiveConfirmation(view);
    view.applyThreadUnavailable("other");
    expect(view.containerEl.querySelector(".codex-panel__archive-confirm")).not.toBeNull();
    void act(() => view.applyThreadUnavailable(thread.id));
    expect(view.containerEl.querySelector(".codex-panel__archive-confirm")).toBeNull();
  });

  it("locks a rename save, restores its draft on failure, and closes after a successful retry", async () => {
    const saved = deferred();
    const renameThreadRequest = vi
      .fn<ThreadsViewHost["threadMutations"]["renameThread"]>()
      .mockReturnValueOnce(saved.promise)
      .mockResolvedValueOnce(undefined);
    const host = threadsHost({ threadMutations: threadMutationCommandsMock({ renameThread: renameThreadRequest }) });
    const view = await threadsView(host);
    document.body.append(view.containerEl);

    await view.refresh();
    const button = view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Rename thread"]');
    if (!button) throw new Error("Missing rename button");
    button.focus();
    const removeSpy = simulateChromiumFocusOutOnRemoval(button);
    try {
      void act(() => {
        button.click();
      });
      expect(removeSpy).toHaveBeenCalledOnce();
    } finally {
      removeSpy.mockRestore();
    }
    const firstInput = renameInput(view);
    expect(document.activeElement).toBe(firstInput);
    expect([firstInput.selectionStart, firstInput.selectionEnd]).toEqual([0, firstInput.value.length]);
    firstInput.click();
    expect(host.openThreadInAvailableView).not.toHaveBeenCalled();
    changeInputValue(firstInput, "  Saved   title  ");
    firstInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    expect(renameThreadRequest).not.toHaveBeenCalled();
    firstInput.blur();
    await waitForAsyncWork(() =>
      expect(renameThreadRequest).toHaveBeenCalledExactlyOnceWith("thread", "  Saved   title  ", expect.any(AbortSignal)),
    );

    firstInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Rename thread"]')?.click();
    expect(view.containerEl.querySelector<HTMLInputElement>(".codex-panel-threads__rename-input")?.disabled).toBe(true);

    saved.reject(new Error("Rename failed."));
    await vi.waitFor(() => expect(notices).toContain("Rename failed."));

    expect(view.containerEl.querySelector<HTMLInputElement>(".codex-panel-threads__rename-input")?.value).toBe("  Saved   title  ");
    expect(view.containerEl.querySelector<HTMLInputElement>(".codex-panel-threads__rename-input")?.disabled).toBe(false);
    expect(view.containerEl.querySelector(".codex-panel-threads__status")).toBeNull();

    renameInput(view).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await waitForAsyncWork(() => expect(renameThreadRequest).toHaveBeenCalledTimes(2));
    expect(renameThreadRequest).toHaveBeenLastCalledWith("thread", "  Saved   title  ", expect.any(AbortSignal));
    await waitForAsyncWork(() => expect(view.containerEl.querySelector(".codex-panel-threads__rename-input")).toBeNull());
  });

  it.each([
    {
      label: "Archive thread without saving",
      saveMarkdown: false,
      outcome: new Error("Archive failed."),
      expectedNotices: ["Archive failed."],
    },
    {
      label: "Archive thread without saving",
      saveMarkdown: false,
      outcome: { kind: "blocked", reason: "thread-busy", exportedPath: null } satisfies ArchiveThreadResult,
      expectedNotices: ["Finish or interrupt the thread before archiving it."],
    },
    {
      label: "Save and archive thread",
      saveMarkdown: true,
      outcome: { kind: "failed", message: "Archive failed.", exportedPath: "Codex Archives/thread.md" } satisfies ArchiveThreadResult,
      expectedNotices: ["Saved thread to Codex Archives/thread.md.", "Archive failed."],
    },
  ])("keeps retry controls and reports the outcome of $label", async ({ label, saveMarkdown, outcome, expectedNotices }) => {
    const archiveThread = vi.fn<ThreadsViewHost["threadMutations"]["archiveThread"]>();
    if (outcome instanceof Error) archiveThread.mockRejectedValue(outcome);
    else archiveThread.mockResolvedValue(outcome);
    const view = await threadsView(threadsHost({ threadMutations: threadMutationCommandsMock({ archiveThread }) }));
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("Thread preview"));
    openArchiveConfirmation(view);
    view.containerEl.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click();
    await waitForAsyncWork(() => expect(notices).toEqual(expectedNotices));
    expect(archiveThread).toHaveBeenCalledWith("thread", { saveMarkdown });
    expect(view.containerEl.querySelector(".codex-panel-threads__status")).toBeNull();
    expect(view.containerEl.querySelector(".codex-panel__archive-confirm")).not.toBeNull();
  });

  it("allows keyboard focus to auto-name a draft and saves the generated title when leaving the editor", async () => {
    const context = { userRequest: "Fix thread renaming in the threads view", assistantResponse: "Updated the rename UI." };
    const titlePort = titlePortFixture();
    titlePort.persistedContext.mockResolvedValue(context);
    titlePort.generateTitle.mockResolvedValue("Threads rename UI");
    const host = threadsHost({ threadTitlePort: titlePort });
    const view = await threadsView(host);
    document.body.append(view.containerEl);

    await openRenameEditor(view);
    await waitForAsyncWork(() =>
      expect(view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Auto-name thread"]')?.disabled).toBe(false),
    );
    const autoName = view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Auto-name thread"]');
    if (!autoName) throw new Error("Missing auto-name button");
    autoName.focus();
    expect(document.activeElement).toBe(autoName);
    expect(host.threadMutations.renameThread).not.toHaveBeenCalled();
    autoName.click();

    await waitForAsyncWork(() => {
      expect(titlePort.persistedContext).toHaveBeenCalledExactlyOnceWith("thread");
      expect(titlePort.generateTitle).toHaveBeenCalledExactlyOnceWith(context, expect.any(AbortSignal));
      expect(view.containerEl.querySelector<HTMLInputElement>(".codex-panel-threads__rename-input")?.value).toBe("Threads rename UI");
    });
    const input = renameInput(view);
    expect(document.activeElement).toBe(input);
    input.blur();
    await waitForAsyncWork(() =>
      expect(host.threadMutations.renameThread).toHaveBeenCalledExactlyOnceWith("thread", "Threads rename UI", expect.any(AbortSignal)),
    );
  });

  it("keeps loading auto-name history while a rename save is in flight", async () => {
    const history = deferred<ThreadTitleContext | null>();
    const saved = deferred();
    const titlePort = titlePortFixture();
    titlePort.persistedContext.mockReturnValue(history.promise);
    titlePort.generateTitle.mockResolvedValue("Generated title");
    const view = await threadsView(
      threadsHost({
        threadTitlePort: titlePort,
        threadMutations: threadMutationCommandsMock({ renameThread: vi.fn(() => saved.promise) }),
      }),
    );
    document.body.append(view.containerEl);

    await openRenameEditor(view);
    await waitForAsyncWork(() => expect(titlePort.persistedContext).toHaveBeenCalledOnce());
    expect(view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Auto-name thread"]')?.disabled).toBe(true);
    const input = renameInput(view);
    input.blur();
    changeInputValue(input, "Changed while saving");
    history.resolve({ userRequest: "Name this", assistantResponse: "Done." });
    saved.reject(new Error("Rename failed."));

    await waitForAsyncWork(() => {
      expect(titlePort.persistedContext).toHaveBeenCalledOnce();
      expect(view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Auto-name thread"]')?.disabled).toBe(false);
    });
    const autoName = view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Auto-name thread"]');
    autoName?.click();
    await waitForAsyncWork(() => {
      expect(titlePort.generateTitle).toHaveBeenCalledOnce();
      expect(view.containerEl.querySelector<HTMLInputElement>(".codex-panel-threads__rename-input")?.value).toBe("Generated title");
    });
  });

  it("does not remount the threads view when auto-name finishes after close", async () => {
    const generatedTitle = deferred<string | null>();
    const titlePort = titlePortFixture();
    titlePort.persistedContext.mockResolvedValue({ userRequest: "Name this", assistantResponse: "Done." });
    titlePort.generateTitle.mockReturnValue(generatedTitle.promise);
    const view = await threadsView(threadsHost({ threadTitlePort: titlePort }));

    await openRenameEditor(view);
    await startAutoName(view);
    await waitForAsyncWork(() => {
      expect(titlePort.generateTitle).toHaveBeenCalledOnce();
    });
    const generationSignal = titlePort.generateTitle.mock.calls[0]?.[1];
    await view.onClose();
    expect(generationSignal?.aborted).toBe(true);
    generatedTitle.resolve("Late title");
    await act(async () => {
      await generatedTitle.promise;
    });

    expect(view.containerEl.childElementCount).toBe(0);
    expect(view.containerEl.textContent).not.toContain("Late title");
  });

  it("keeps auto-name cancellation available off-row and preserves the draft against a late title", async () => {
    mountAuthoredStyles();
    const generatedTitle = deferred<string | null>();
    const titlePort = titlePortFixture();
    titlePort.persistedContext.mockResolvedValue({ userRequest: "Name this", assistantResponse: "Done." });
    titlePort.generateTitle.mockReturnValue(generatedTitle.promise);
    const host = threadsHost({ threadTitlePort: titlePort });
    const view = await threadsView(host);
    document.body.append(view.containerEl);

    await openRenameEditor(view);
    changeInputValue(renameInput(view), "My title draft");
    await startAutoName(view);
    await waitForAsyncWork(() => {
      expect(titlePort.generateTitle).toHaveBeenCalledOnce();
      expect(view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Auto-name thread"]')).toBeNull();
      expect(view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Cancel auto-name"]')).not.toBeNull();
    });

    const input = renameInput(view);
    expect(input.disabled).toBe(true);
    moveOutsideThreadsView();
    expectExposedThreadActions(view);
    const cancel = view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Cancel auto-name"]');
    expect(cancel?.disabled).toBe(false);
    cancel?.focus();
    cancel?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    cancel?.blur();
    expect(renameInput(view).disabled).toBe(true);
    expect(host.threadMutations.renameThread).not.toHaveBeenCalled();
    const generationSignal = titlePort.generateTitle.mock.calls[0]?.[1];
    expect(generationSignal?.aborted).toBe(false);
    void act(() => {
      cancel?.click();
    });
    const editableInput = view.containerEl.querySelector<HTMLInputElement>(".codex-panel-threads__rename-input");
    expect(generationSignal?.aborted).toBe(true);
    expect(editableInput?.disabled).toBe(false);
    expect(editableInput?.value).toBe("My title draft");
    expect(document.activeElement).toBe(editableInput);
    generatedTitle.resolve("Generated title");
    await act(async () => {
      await generatedTitle.promise;
    });

    expect(renameInput(view).value).toBe("My title draft");
    expect(view.containerEl.textContent).not.toContain("Generated title");
    const autoName = view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Auto-name thread"]');
    if (!autoName) throw new Error("Missing auto-name button");
    autoName.focus();
    void act(() => {
      autoName.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(view.containerEl.querySelector(".codex-panel-threads__rename-input")).toBeNull();
    expect(document.activeElement).toBe(view.containerEl.querySelector(".codex-panel-threads__row-main"));
    expect(
      [...view.containerEl.querySelectorAll(".codex-panel-threads__row button")].map(
        (button) => button.getAttribute("aria-label") ?? button.textContent,
      ),
    ).toEqual(["Rename thread", "Archive thread", "Pin thread"]);
    moveOutsideThreadsView();
    expect(view.containerEl.querySelector(".codex-panel-threads__row-title")?.textContent).toBe("Thread preview");
    expect(host.threadMutations.renameThread).not.toHaveBeenCalled();
  });

  it("keeps accessible rename labels and save targets distinct in two open views", async () => {
    const views = [];
    for (const id of ["first", "second"]) {
      const { catalog } = threadCatalogFixture(async () => [threadListRecord({ id, name: id })]);
      const host = threadsHost({ threadCatalog: catalog });
      const view = await threadsView(host);
      await openRenameEditor(view);
      views.push({ id, host, view, input: renameInput(view) });
    }
    document.body.append(...views.map(({ view }) => view.containerEl));
    for (const { view, input } of views) {
      const label = document.getElementById(input.getAttribute("aria-labelledby") ?? "");
      expect(label?.textContent).toBe("Thread name");
      expect(view.containerEl.contains(label)).toBe(true);
    }
    for (const { id, host, input } of views) {
      changeInputValue(input, `New ${id}`);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await waitForAsyncWork(() =>
        expect(host.threadMutations.renameThread).toHaveBeenCalledExactlyOnceWith(id, `New ${id}`, expect.any(AbortSignal)),
      );
    }
  });

  it("keeps replacement rows when a detached runtime's refresh finishes late", async () => {
    const oldRows = deferred<ReturnType<typeof threadListRecord>[]>();
    const original = threadCatalogFixture(() => oldRows.promise);
    const view = await threadsView(threadsHost({ threadCatalog: original.catalog }));
    const refreshing = view.refresh();
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("Loading threads..."));
    const detaching = view.detachRuntime();
    const { catalog } = threadCatalogFixture(async () => [threadListRecord({ id: "new", name: "New runtime" })]);
    view.attachRuntime(threadsHost({ threadCatalog: catalog }));
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("New runtime"));
    oldRows.resolve([threadListRecord({ id: "old", name: "Old runtime" })]);
    await Promise.all([detaching, refreshing]);
    expect(Array.from(view.containerEl.querySelectorAll(".codex-panel-threads__row-title"), (row) => row.textContent)).toEqual([
      "New runtime",
    ]);
  });
});

function threadFixture(overrides: Partial<Thread> = {}): Thread {
  return panelThreadFixture({ id: "thread", ...overrides });
}

function openArchiveConfirmation(view: CodexThreadsView): void {
  void act(() => {
    view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Archive thread"]')?.click();
  });
}

function renameInput(view: CodexThreadsView): HTMLInputElement {
  const input = view.containerEl.querySelector<HTMLInputElement>(".codex-panel-threads__rename-input");
  if (!input) throw new Error("Missing rename input");
  return input;
}

function simulateChromiumFocusOutOnRemoval(button: HTMLButtonElement) {
  const remove = button.remove.bind(button);
  return vi.spyOn(button, "remove").mockImplementation(() => {
    button.blur();
    remove();
  });
}

function moveOutsideThreadsView(): void {
  const outside = document.body.appendChild(document.createElement("button"));
  onTestFinished(() => outside.remove());
  outside.focus();
  outside.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
}

function expectExposedThreadActions(view: CodexThreadsView): void {
  const row = view.containerEl.querySelector<HTMLElement>(".codex-panel-threads__row");
  const slot = row?.querySelector<HTMLElement>(".codex-panel-ui__nav-row-actions");
  if (!row || !slot) throw new Error("Missing thread row actions");
  expect(row.contains(document.activeElement)).toBe(false);
  expect(row.matches(":hover")).toBe(false);
  expect(getComputedStyle(slot).overflow).toBe("visible");
  for (const element of [slot, ...slot.querySelectorAll("button")]) {
    expect(getComputedStyle(element).opacity).not.toBe("0");
    expect(getComputedStyle(element).pointerEvents).not.toBe("none");
  }
}

async function openRenameEditor(view: CodexThreadsView): Promise<void> {
  await view.refresh();
  const button = view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Rename thread"]');
  if (!button) throw new Error("Missing rename thread button");
  void act(() => {
    button.click();
  });
}

async function startAutoName(view: CodexThreadsView): Promise<void> {
  await waitForAsyncWork(() => {
    const button = view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Auto-name thread"]');
    expect(button?.disabled).toBe(false);
  });
  const button = view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Auto-name thread"]');
  if (!button) throw new Error("Missing auto-name thread button");
  void act(() => {
    button.click();
  });
}
