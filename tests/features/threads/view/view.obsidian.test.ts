// @vitest-environment jsdom
import { signal } from "@preact/signals";
import { act } from "preact/test-utils";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { BUILT_IN_PINNED_THREAD_SECTION_ID } from "../../../../src/app-server/protocol/thread";
import { type PanelThreadActivity, threadListActivity } from "../../../../src/domain/threads/activity";
import { expectPresent } from "../../../support/expect-present";
import type { ThreadsViewHost } from "../../../../src/features/threads/view/session";
import type { ArchiveThreadResult } from "../../../../src/features/threads/workflows/thread-mutation-commands";
import { notices } from "../../../mocks/obsidian";
import { deferred, waitForAsyncWork } from "../../../support/async";
import { mountAuthoredStyles } from "../../../support/authored-styles";
import { changeInputValue, installObsidianDomShims } from "../../../support/dom";
import { panelThreadFixture } from "../../../support/panel-thread";
import { type ThreadListReader, threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";
import { threadsHost, threadsView } from "./view.fixture";

installObsidianDomShims();

describe("CodexThreadsView", () => {
  beforeEach(() => {
    notices.length = 0;
  });

  it("navigates the sidebar from its view scope without adding Tab stops", async () => {
    mountAuthoredStyles();
    const theme = document.createElement("style");
    theme.textContent = "body { --interactive-accent: blue; --background-modifier-border-focus: green; }";
    document.head.append(theme);
    onTestFinished(() => theme.remove());
    const { root, host, press, confirmation } = await threadsView({
      read: async () => [threadListRecord({ id: "one" }), threadListRecord({ id: "two" })],
    });
    document.body.append(root);
    await vi.waitFor(() => expect(root.querySelectorAll(".codex-panel-threads__row-main")).toHaveLength(2));
    const [first, second] = root.querySelectorAll(".codex-panel-threads__row-main");
    expect([...root.querySelectorAll("*")].filter((el) => el instanceof HTMLElement && el.tabIndex >= 0)).toEqual([]);
    expect(first?.tagName).toBe("DIV");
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
    expect(confirmation()).not.toBeNull();
    press("Escape");
    expect(confirmation()).toBeNull();
    expect(document.activeElement).toBe(second);
    expect(host.openThreadInAvailableView).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("enters the sidebar from the workspace with threads available: %s", async (available) => {
    const { view, root, host, press } = await threadsView({
      read: async () => (available ? [threadListRecord({ id: "first" })] : []),
    });
    document.body.append(root);
    await view.refresh();
    press("Enter");
    expect(vi.mocked(host.openThreadInAvailableView).mock.calls).toEqual(available ? [["first"]] : []);
    press("Home");
    expect(document.activeElement).toBe(
      expectPresent(root.querySelector(available ? ".codex-panel-threads__row-main" : '[aria-label="Open new panel"]')),
    );
  });

  it.each(["thread", "new-panel"])("reports %s navigation failure only while the view is open", async (target) => {
    const pending = deferred();
    const navigate = vi.fn().mockRejectedValueOnce(new Error("Could not open panel")).mockReturnValueOnce(pending.promise);
    const { view, root } = await threadsView(target === "thread" ? { openThreadInAvailableView: navigate } : { openNewPanel: navigate });
    await view.refresh();
    const selector = target === "thread" ? ".codex-panel-threads__row-main" : '[aria-label="Open new panel"]';
    root.querySelector<HTMLElement>(selector)?.click();
    await waitForAsyncWork(() => {
      expect(notices).toEqual(["Could not open panel"]);
    });
    root.querySelector<HTMLElement>(selector)?.click();
    await waitForAsyncWork(() => expect(navigate).toHaveBeenCalledTimes(2));
    await view.onClose();
    await act(async () => pending.reject(new Error("Closed view navigation failed")));
    expect(notices).toEqual(["Could not open panel"]);
  });

  it("keeps the view closed when an outstanding refresh delivers a late thread", async () => {
    const pending = deferred<ReturnType<typeof threadListRecord>[]>();
    const { view, root } = await threadsView({ read: () => pending.promise });
    const refresh = view.refresh();
    await vi.waitFor(() => expect(root.querySelector('[role="status"]')?.textContent).toBe("Loading threads..."));
    expect(root.textContent).not.toContain("No threads");

    await view.onClose();
    pending.resolve([threadListRecord({ id: "late", preview: "Late thread" })]);
    await refresh;
    expect(root.childElementCount).toBe(0);
  });

  it.each([{ titles: [] }, { titles: ["First thread"] }])(
    "distinguishes a pending first list reply from a settled result: $titles",
    async ({ titles }) => {
      const first = deferred<ReturnType<typeof threadListRecord>[]>();
      const { root, rowTitles } = await threadsView({ read: () => first.promise });

      expect(root.querySelector('[role="status"]')?.textContent).toMatch(/loading/i);
      expect(root.querySelector(".codex-panel-threads__empty")).toBeNull();
      expect(rowTitles()).toEqual([]);
      await act(async () => {
        first.resolve(titles.map((name, index) => threadListRecord({ id: String(index), name })));
      });
      await vi.waitFor(() => {
        expect(root.querySelector('[role="status"]')).toBeNull();
        expect(!!root.querySelector(".codex-panel-threads__empty")).toBe(titles.length === 0);
        expect(rowTitles()).toEqual(titles);
      });
    },
  );

  it("shows an initial list failure and recovers when Refresh is clicked", async () => {
    const read = vi
      .fn<ThreadListReader>()
      .mockRejectedValueOnce(new Error("Codex app-server stopped."))
      .mockResolvedValue([threadListRecord({ id: "recovered", preview: "Recovered thread" })]);
    const { root, button } = await threadsView({ read });

    await vi.waitFor(() => expect(root.querySelector('[role="status"]')?.textContent).toBe("Codex app-server stopped."));
    expect(root.querySelector(".codex-panel-threads__empty")).toBeNull();

    expectPresent(button("Refresh threads")).click();
    await vi.waitFor(() => expect(root.querySelector(".codex-panel-threads__row-title")?.textContent).toBe("Recovered thread"));
    expect(root.querySelector('[role="status"]')).toBeNull();
  });

  it("keeps existing threads and notifies when an explicit refresh fails", async () => {
    const read = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([threadListRecord({ id: "cached", preview: "Cached thread" })])
      .mockRejectedValueOnce(new Error("Refresh failed."));
    const { root, button } = await threadsView({ read });
    await vi.waitFor(() => expect(root.textContent).toContain("Cached thread"));
    expectPresent(button("Refresh threads")).click();
    await vi.waitFor(() => expect(notices).toContain("Refresh failed."));
    expect(root.textContent).toContain("Cached thread");
    expect(root.querySelector(".codex-panel-threads__status")).toBeNull();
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
    const { view, root, host, rowTitles } = await threadsView({ threadCatalog: catalog });
    await view.refresh();

    expect(rowTitles()).toEqual(["Pinned thread", "Recent activity", "Updated newer"]);
    const unpin = root.querySelector<HTMLButtonElement>('.codex-panel-threads__row [aria-label="Unpin thread"]:last-child');
    expect(unpin?.getAttribute("aria-pressed")).toBe("true");
    unpin?.click();
    expect(host.threadMutations.setThreadPinned).toHaveBeenCalledExactlyOnceWith("pinned", false);
    expect(root.querySelectorAll(".codex-panel-threads__group-divider")).toHaveLength(1);
  });

  it("changes the primary action on an open archive confirmation when the preference changes", async () => {
    const archiveExportEnabled = signal(false);
    const { view, root, button, openArchive } = await threadsView({
      settings: () => ({ archiveExportEnabled: archiveExportEnabled.value }),
    });
    await view.refresh();
    document.body.append(root);
    expectPresent(button("Archive thread")).focus();
    openArchive();
    const confirmation = expectPresent(root.querySelector<HTMLButtonElement>(".codex-panel-threads__archive-default"));
    expect(document.activeElement).toBe(confirmation);
    const heldEnter = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    confirmation.dispatchEvent(heldEnter);
    expect(heldEnter.defaultPrevented).toBe(true);
    const primary = () => root.querySelector(".codex-panel-threads__archive-default")?.getAttribute("aria-label");
    expect(primary()).toBe("Archive thread without saving");
    void act(() => {
      archiveExportEnabled.value = true;
    });
    expect(primary()).toBe("Save and archive thread");
  });

  it("keeps archive confirmation through title pointerdown, then clears it before navigation", async () => {
    const opened = deferred();
    let archiveConfirmVisibleWhenOpening: boolean | null = null;
    const openThreadInAvailableView = vi.fn(() => {
      archiveConfirmVisibleWhenOpening = confirmation() !== null;
      return opened.promise;
    });

    const { view, root, host, button, confirmation, openArchive } = await threadsView({
      openThreadInAvailableView,
    });
    document.body.append(root);

    try {
      await view.refresh();
      openArchive();
      expect(host.threadMutations.archiveThread).not.toHaveBeenCalled();
      const title = expectPresent(root.querySelector<HTMLElement>(".codex-panel-threads__row-title"));

      title.parentElement?.focus();
      expect(document.activeElement).toBe(title.parentElement);
      const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
      title.dispatchEvent(down);
      expect(down.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(document.body);
      expect(confirmation()).not.toBeNull();
      title.click();

      expect(openThreadInAvailableView).toHaveBeenCalledExactlyOnceWith("thread");
      expect(archiveConfirmVisibleWhenOpening).toBe(false);
      expect(confirmation()).toBeNull();

      openArchive();
      void act(() => {
        document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      });
      expect(confirmation()).toBeNull();

      openArchive();
      const archiveWithoutSaving = expectPresent(button("Archive thread without saving"));
      archiveWithoutSaving.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      expect(confirmation()).not.toBeNull();
      archiveWithoutSaving.click();

      await waitForAsyncWork(() => expect(host.threadMutations.archiveThread).toHaveBeenCalledWith("thread", { saveMarkdown: false }));
      expect(openThreadInAvailableView).toHaveBeenCalledOnce();
    } finally {
      opened.resolve(undefined);
      await view.onClose();
      root.remove();
    }
  });

  it.each([false, true])("loads a requested next page with an empty first page: %s", async (empty) => {
    const firstPage = empty ? [] : [threadListRecord({ id: "first", preview: "First page" })];
    const next = deferred<ReturnType<typeof threadListRecord>[]>();
    const { root, press, rowTitles, loadMore } = await threadsView({
      read: async (_archived, cursor) => {
        if (cursor === "more") return next.promise;
        return { data: firstPage, nextCursor: "more" };
      },
    });

    await vi.waitFor(() => expect(loadMore()?.textContent).toBe("Load more threads"));
    expect(root.textContent).not.toContain("No threads");
    document.body.append(root);
    press("End");
    expect(document.activeElement).toBe(loadMore());
    loadMore()?.click();
    await vi.waitFor(() => expect(loadMore()?.disabled).toBe(true));
    expect(document.activeElement).toBe(root.querySelector(empty ? '[aria-label="Open new panel"]' : ".codex-panel-threads__row-main"));
    next.resolve([threadListRecord({ id: "second", preview: "Second page" })]);
    await vi.waitFor(() => expect(root.textContent).toContain("Second page"));
    expect(rowTitles()).toEqual(empty ? ["Second page"] : ["First page", "Second page"]);
    expect(loadMore()).toBeNull();
  });

  it("disables expansion of cached rows while the shared catalog refreshes", async () => {
    const firstPage = { data: [threadListRecord({ id: "cached", name: "Cached thread" })], nextCursor: "more" };
    const fresh = deferred<typeof firstPage>();
    const read = vi.fn<ThreadListReader>().mockResolvedValueOnce(firstPage).mockReturnValue(fresh.promise);
    const { catalog } = threadCatalogFixture(read);
    await catalog.fetchActiveThreads();
    const { root, loadMore } = await threadsView({ threadCatalog: catalog });
    await vi.waitFor(() => expect(loadMore()?.disabled).toBe(true));
    expect(root.textContent).toContain("Cached thread");
    expect(loadMore()?.textContent).toBe("Load more threads");
    fresh.resolve(firstPage);
    await vi.waitFor(() => expect(loadMore()?.disabled).toBe(false));
  });

  it("keeps the current page and lets the user retry a failed expansion", async () => {
    const first = threadListRecord({ id: "first", preview: "First page" });
    const next = vi.fn<ThreadListReader>().mockRejectedValueOnce(new Error("Load more failed.")).mockResolvedValue([]);
    const { root, loadMore } = await threadsView({
      read: async (archived, cursor) => (cursor === "more" ? next(archived, cursor) : { data: [first], nextCursor: "more" }),
    });
    await vi.waitFor(() => expect(loadMore()?.disabled).toBe(false));
    loadMore()?.click();
    await vi.waitFor(() => expect(notices).toContain("Load more failed."));
    expect(root.textContent).toContain("First page");
    expect(root.querySelector('[role="status"]')).toBeNull();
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

    const { view, root, button, openArchive } = await threadsView({
      threadActivity: activity,
      mutations: { archiveThread },
    });
    document.body.append(root);

    await view.refresh();
    openArchive();
    moveOutsideThreadsView();
    expectExposedThreadActions(root);
    expectPresent(button("Save and archive thread")).click();
    await waitForAsyncWork(() => expect(archiveThread).toHaveBeenCalledWith("thread", { saveMarkdown: true }));
    moveOutsideThreadsView();
    expectExposedThreadActions(root);
    await vi.waitFor(() => expect(button("Save and archive thread")?.disabled).toBe(true));
    expect(button("Archive thread without saving")?.disabled).toBe(true);
    expectPresent(button("Save and archive thread")).click();
    expect(archiveThread).toHaveBeenCalledOnce();

    await view.onClose();
    archived.resolve({ kind: "archived", exportedPath: "Codex Archives/thread.md" });
    await archived.promise;
    expect(notices).toEqual([]);
    expect(root.childElementCount).toBe(0);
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
    const { root, button } = await threadsView({ threadActivity: activity });
    await waitForAsyncWork(() => expect(root.textContent).toContain("Thread preview"));

    const row = root.querySelector(".codex-panel-threads__row-main");
    const statuses = ["pending", "running", "unread", "open"].filter((name) =>
      row?.classList.contains(`codex-panel-threads__row--${name}`),
    );
    expect(statuses).toEqual(status ? [status] : []);
    expect(root.querySelector(".is-selected") !== null).toBe(panel.lastFocused === true);
    const archive = button("Archive thread");
    expect(archive?.disabled).toBe(blocked);
    void act(() => {
      archive?.click();
    });
    expect(root.querySelector('[aria-label="Archive thread without saving"]') !== null).toBe(!blocked);
  });

  it("keeps replacement panel activity on a visible row while the catalog observer is delayed", async () => {
    const source = panelThreadFixture({ id: "source", preview: "Source" });
    const replacement = panelThreadFixture({ id: "replacement", preview: "Replacement" });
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
    const { root, button } = await threadsView({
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
    });

    const expectActiveRow = (title: string) => {
      const rows = root.querySelectorAll(".codex-panel-threads__row");
      expect(rows).toHaveLength(1);
      expect(rows[0]?.querySelector(".codex-panel-threads__row--selected.codex-panel-threads__row--running")?.textContent).toBe(title);
    };

    activities = [{ threadId: "replacement", lastFocused: true, pending: false, turnBusy: true, unread: false }];
    activity.value = threadListActivity(activities);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expectActiveRow("Source");
    expect(button("Archive thread")?.disabled).toBe(false);

    serverThreads = [threadListRecord({ id: replacement.id, preview: replacement.preview })];
    activity.value = threadListActivity(activities);
    pending.finish(true);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expectActiveRow("Replacement");
    expect(button("Archive thread")?.disabled).toBe(true);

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
    const generated = deferred<string | null>();
    const { view, titlePort, confirmation, openArchive, renameField, openRenameEditor, startAutoName } = await threadsView({
      read: async () => rows,
      context: { userRequest: "Question", assistantResponse: "Answer" },
      title: generated.promise,
    });
    await openRenameEditor();
    await startAutoName();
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
    expect(renameField()).toBeNull();

    openArchive();
    view.applyThreadUnavailable("other");
    expect(confirmation()).not.toBeNull();
    void act(() => view.applyThreadUnavailable(thread.id));
    expect(confirmation()).toBeNull();
  });

  it("locks a rename save, restores its draft on failure, and closes after a successful retry", async () => {
    const saved = deferred();
    const renameThreadRequest = vi
      .fn<ThreadsViewHost["threadMutations"]["renameThread"]>()
      .mockReturnValueOnce(saved.promise)
      .mockResolvedValueOnce(undefined);
    const { view, root, host, button, renameField } = await threadsView({ mutations: { renameThread: renameThreadRequest } });
    document.body.append(root);

    await view.refresh();
    const renameButton = expectPresent(button("Rename thread"));
    renameButton.focus();
    const removeSpy = simulateChromiumFocusOutOnRemoval(renameButton);
    try {
      void act(() => {
        renameButton.click();
      });
      expect(removeSpy).toHaveBeenCalledOnce();
    } finally {
      removeSpy.mockRestore();
    }
    const firstInput = expectPresent(renameField());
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
    button("Rename thread")?.click();
    expect(renameField()?.disabled).toBe(true);

    saved.reject(new Error("Rename failed."));
    await vi.waitFor(() => expect(notices).toContain("Rename failed."));

    expect(renameField()?.value).toBe("  Saved   title  ");
    expect(renameField()?.disabled).toBe(false);
    expect(root.querySelector(".codex-panel-threads__status")).toBeNull();

    expectPresent(renameField()).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await waitForAsyncWork(() => expect(renameThreadRequest).toHaveBeenCalledTimes(2));
    expect(renameThreadRequest).toHaveBeenLastCalledWith("thread", "  Saved   title  ", expect.any(AbortSignal));
    await waitForAsyncWork(() => expect(renameField()).toBeNull());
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
    const { root, button, confirmation, openArchive } = await threadsView({ mutations: { archiveThread } });
    await waitForAsyncWork(() => expect(root.textContent).toContain("Thread preview"));
    openArchive();
    expectPresent(button(label)).click();
    await waitForAsyncWork(() => expect(notices).toEqual(expectedNotices));
    expect(archiveThread).toHaveBeenCalledWith("thread", { saveMarkdown });
    expect(root.querySelector(".codex-panel-threads__status")).toBeNull();
    expect(confirmation()).not.toBeNull();
  });

  it("allows keyboard focus to auto-name a draft and saves the generated title when leaving the editor", async () => {
    const context = { userRequest: "Fix thread renaming in the threads view", assistantResponse: "Updated the rename UI." };
    const { root, host, titlePort, button, renameField, openRenameEditor } = await threadsView({ context, title: "Threads rename UI" });
    document.body.append(root);

    await openRenameEditor();
    await waitForAsyncWork(() => expect(button("Auto-name thread")?.disabled).toBe(false));
    const autoName = expectPresent(button("Auto-name thread"));
    autoName.focus();
    expect(document.activeElement).toBe(autoName);
    expect(host.threadMutations.renameThread).not.toHaveBeenCalled();
    autoName.click();

    await waitForAsyncWork(() => {
      expect(titlePort.persistedContext).toHaveBeenCalledExactlyOnceWith("thread");
      expect(titlePort.generateTitle).toHaveBeenCalledExactlyOnceWith(context, expect.any(AbortSignal));
      expect(renameField()?.value).toBe("Threads rename UI");
    });
    const input = expectPresent(renameField());
    expect(document.activeElement).toBe(input);
    input.blur();
    await waitForAsyncWork(() =>
      expect(host.threadMutations.renameThread).toHaveBeenCalledExactlyOnceWith("thread", "Threads rename UI", expect.any(AbortSignal)),
    );
  });

  it("keeps manual renaming independent of history even when saving fails", async () => {
    const saved = deferred();
    const { root, titlePort, button, renameField, openRenameEditor, startAutoName } = await threadsView({
      context: { userRequest: "Name this", assistantResponse: "Done." },
      title: "Generated title",
      mutations: { renameThread: vi.fn(() => saved.promise) },
    });
    document.body.append(root);
    await openRenameEditor();
    const input = expectPresent(renameField());
    changeInputValue(input, "Manual title");
    input.blur();
    await waitForAsyncWork(() => expect(button("Auto-name thread")?.disabled).toBe(true));
    saved.reject(new Error("Rename failed."));
    await waitForAsyncWork(() => expect(button("Auto-name thread")?.disabled).toBe(false));
    expect(renameField()?.value).toBe("Manual title");
    expect(titlePort.persistedContext).not.toHaveBeenCalled();
    await startAutoName();
    await waitForAsyncWork(() => expect(renameField()?.value).toBe("Generated title"));
    expect(titlePort.persistedContext).toHaveBeenCalledOnce();
  });

  it("returns focus and preserves manual input when there is no exchange to name", async () => {
    const { root, renameField, openRenameEditor, startAutoName, titlePort } = await threadsView();
    document.body.append(root);
    await openRenameEditor();
    changeInputValue(expectPresent(renameField()), "My draft");
    await startAutoName();
    await waitForAsyncWork(() => expect(notices).toContain("A completed exchange is needed to suggest a title."));
    expect(titlePort.generateTitle).not.toHaveBeenCalled();
    expect(renameField()?.value).toBe("My draft");
    expect(document.activeElement).toBe(renameField());
  });

  it("does not remount the threads view when auto-name finishes after close", async () => {
    const generatedTitle = deferred<string | null>();
    const { view, root, titlePort, openRenameEditor, startAutoName } = await threadsView({
      context: { userRequest: "Name this", assistantResponse: "Done." },
      title: generatedTitle.promise,
    });

    await openRenameEditor();
    await startAutoName();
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

    expect(root.childElementCount).toBe(0);
    expect(root.textContent).not.toContain("Late title");
  });

  it("keeps auto-name cancellation available off-row and preserves the draft against a late title", async () => {
    mountAuthoredStyles();
    const generatedTitle = deferred<string | null>();
    const { root, host, titlePort, button, renameField, openRenameEditor, startAutoName } = await threadsView({
      context: { userRequest: "Name this", assistantResponse: "Done." },
      title: generatedTitle.promise,
    });
    document.body.append(root);

    await openRenameEditor();
    changeInputValue(expectPresent(renameField()), "My title draft");
    await startAutoName();
    await waitForAsyncWork(() => {
      expect(titlePort.generateTitle).toHaveBeenCalledOnce();
      expect(button("Auto-name thread")).toBeNull();
      expect(button("Cancel auto-name")).not.toBeNull();
    });

    const input = expectPresent(renameField());
    expect(input.disabled).toBe(true);
    moveOutsideThreadsView();
    expectExposedThreadActions(root);
    const cancel = expectPresent(button("Cancel auto-name"));
    expect(cancel.disabled).toBe(false);
    cancel.focus();
    cancel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    cancel.blur();
    expect(expectPresent(renameField()).disabled).toBe(true);
    expect(host.threadMutations.renameThread).not.toHaveBeenCalled();
    const generationSignal = titlePort.generateTitle.mock.calls[0]?.[1];
    expect(generationSignal?.aborted).toBe(false);
    void act(() => {
      cancel.click();
    });
    const editableInput = renameField();
    expect(generationSignal?.aborted).toBe(true);
    expect(editableInput?.disabled).toBe(false);
    expect(editableInput?.value).toBe("My title draft");
    expect(document.activeElement).toBe(editableInput);
    generatedTitle.resolve("Generated title");
    await act(async () => {
      await generatedTitle.promise;
    });

    expect(expectPresent(renameField()).value).toBe("My title draft");
    expect(root.textContent).not.toContain("Generated title");
    const autoName = expectPresent(button("Auto-name thread"));
    autoName.focus();
    void act(() => {
      autoName.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(renameField()).toBeNull();
    expect(document.activeElement).toBe(root.querySelector(".codex-panel-threads__row-main"));
    expect(
      [...root.querySelectorAll(".codex-panel-threads__row button")].map(
        (button) => button.getAttribute("aria-label") ?? button.textContent,
      ),
    ).toEqual(["Rename thread", "Archive thread", "Pin thread"]);
    moveOutsideThreadsView();
    expect(root.querySelector(".codex-panel-threads__row-title")?.textContent).toBe("Thread preview");
    expect(host.threadMutations.renameThread).not.toHaveBeenCalled();
  });

  it("keeps accessible rename labels and save targets distinct in two open views", async () => {
    const views = [];
    for (const id of ["first", "second"]) {
      const { root, host, renameField, openRenameEditor } = await threadsView({ read: async () => [threadListRecord({ id, name: id })] });
      await openRenameEditor();
      views.push({ id, host, root, input: expectPresent(renameField()) });
    }
    document.body.append(...views.map(({ root }) => root));
    for (const { root, input } of views) {
      const label = document.getElementById(input.getAttribute("aria-labelledby") ?? "");
      expect(label?.textContent).toBe("Thread name");
      expect(root.contains(label)).toBe(true);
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
    const { view, root, rowTitles } = await threadsView({ read: () => oldRows.promise });
    const refreshing = view.refresh();
    await waitForAsyncWork(() => expect(root.textContent).toContain("Loading threads..."));
    const detaching = view.detachRuntime();
    view.attachRuntime(threadsHost({ read: async () => [threadListRecord({ id: "new", name: "New runtime" })] }));
    await waitForAsyncWork(() => expect(root.textContent).toContain("New runtime"));
    oldRows.resolve([threadListRecord({ id: "old", name: "Old runtime" })]);
    await Promise.all([detaching, refreshing]);
    expect(rowTitles()).toEqual(["New runtime"]);
  });
});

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

function expectExposedThreadActions(root: HTMLElement): void {
  const row = root.querySelector<HTMLElement>(".codex-panel-threads__row");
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
