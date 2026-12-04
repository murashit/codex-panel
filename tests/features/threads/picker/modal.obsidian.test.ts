// @vitest-environment jsdom

import { Modal } from "obsidian";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { openThreadPicker } from "../../../../src/features/threads/picker/modal.obsidian";
import type { Thread as AppServerThread } from "../../../../src/generated/app-server/v2/Thread";
import { notices } from "../../../mocks/obsidian";
import { deferred, waitForAsyncWork } from "../../../support/async";
import { popoutWindow } from "../../../support/dom";
import { panelThreadFixture as thread } from "../../../support/panel-thread";
import { type ThreadListReader, threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";

const recent = threadListRecord({ id: "recent", name: "Target" });
const older = threadListRecord({ id: "older", name: "Older target" });

function picker(read: ThreadListReader = async () => [recent]) {
  const { catalog } = threadCatalogFixture(read);
  const onClosed = vi.fn();
  const openThreadInCurrentView = vi.fn(async (_id: string) => undefined);
  const openThreadInAvailableView = vi.fn(async (_id: string) => undefined);
  const modal = openThreadPicker(
    { app: {} as never, threadCatalog: catalog, openThreadInCurrentView, openThreadInAvailableView },
    onClosed,
  );
  onTestFinished(() => modal.close());
  const display = vi.fn<(ids: string[]) => void>();
  // The native SuggestModal renders getSuggestions(current input) on each input event.
  modal.inputEl.addEventListener("input", () => {
    display(modal.getSuggestions(modal.inputEl.value).map(({ id }) => id));
  });
  const type = (query: string) => {
    modal.inputEl.value = query;
    modal.inputEl.dispatchEvent(new Event("input"));
  };
  const shows = (ids: string[]) => waitForAsyncWork(() => expect(display).toHaveBeenLastCalledWith(ids));
  return { catalog, modal, display, type, shows, onClosed, openThreadInCurrentView, openThreadInAvailableView };
}

describe("Open thread picker", () => {
  it("redraws pinned rows without fetching and searches older titles on input", async () => {
    const read = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([recent, older])
      .mockResolvedValue([recent, older, threadListRecord({ id: "oldest", name: "Another target" })]);
    const { catalog, type, shows } = picker(read);
    await shows(["recent", "older"]);
    catalog.facts.apply({ type: "thread-upserted", thread: thread({ id: recent.id, name: recent.name }) });
    catalog.facts.apply({ type: "thread-pinned", threadId: older.id, isPinned: true });
    await shows(["older", "recent"]);
    expect(read).toHaveBeenCalledOnce();
    type("target");
    await shows(["recent", "older", "oldest"]);
    type("another");
    await shows(["oldest"]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("shows a failed search in the picker and retries on the next input", async () => {
    const read = vi
      .fn<ThreadListReader>()
      .mockResolvedValueOnce([recent])
      .mockRejectedValueOnce(new Error("Search unavailable"))
      .mockResolvedValue([older]);
    const { modal, type, shows } = picker(read);
    await shows(["recent"]);
    type("target");
    await waitForAsyncWork(() => expect(modal.emptyStateText).toBe("Search unavailable"));
    expect(read).toHaveBeenCalledTimes(2);
    type("target");
    await shows(["older"]);
  });

  it.each(["clear", "close"])("keeps a pending scan from updating the display after %s", async (action) => {
    const scan = deferred<readonly AppServerThread[]>();
    const read = vi.fn<ThreadListReader>().mockResolvedValueOnce([recent]).mockReturnValueOnce(scan.promise);
    const { modal, type, display, shows } = picker(read);
    await shows(["recent"]);
    type("older");
    await shows([]);
    expect(modal.emptyStateText).toBe("Searching older Codex threads…");
    if (action === "clear") type("");
    else modal.close();
    if (action === "clear") await shows(["recent"]);
    const displaysBeforeCompletion = display.mock.calls.length;
    scan.resolve([recent, older]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(display).toHaveBeenCalledTimes(displaysBeforeCompletion);
  });

  it.each(["", "target"])("reflects a published replacement without editing query %j", async (query) => {
    let rows = [recent];
    const { catalog, type, shows, display } = picker(async () => rows);
    await shows(["recent"]);
    type(query);
    await shows(["recent"]);
    const replacement = catalog.beginReplacement(recent.id, "create");
    replacement.attach(thread({ id: older.id, name: older.name }));
    rows = [older];
    replacement.finish(true);
    await waitForAsyncWork(() => expect(display).toHaveBeenLastCalledWith(["older"]));
  });

  it.each(["main", "popout"])("dispatches the selected thread to the requested panel in a %s window", async (target) => {
    const { modal, shows, openThreadInCurrentView, openThreadInAvailableView } = picker();
    await shows(["recent"]);
    const viewWindow = target === "popout" ? popoutWindow() : window;
    const Key = (viewWindow as Window & { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent;
    modal.onChooseSuggestion(thread({ id: recent.id }), new MouseEvent("click", { ctrlKey: true }));
    modal.onChooseSuggestion(thread({ id: recent.id }), new Key("keydown", { key: "Enter" }));
    modal.inputEl.dispatchEvent(new Key("keydown", { key: "Enter", ctrlKey: true }));
    modal.inputEl.dispatchEvent(new Key("keydown", { key: "Enter", metaKey: true }));
    expect(openThreadInCurrentView.mock.calls).toEqual([["recent"], ["recent"]]);
    expect(openThreadInAvailableView.mock.calls).toEqual([["recent"], ["recent"]]);
  });

  it.each([
    { message: "No Codex threads found.", read: async () => [] },
    {
      message: "Offline",
      read: async () => {
        throw new Error("Offline");
      },
    },
  ])("reports $message when the initial list cannot open", async ({ message, read }) => {
    const { onClosed, display } = picker(read);
    await waitForAsyncWork(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(notices.at(-1)).toBe(message);
    expect(display).not.toHaveBeenCalled();
  });

  it("closes once when attaching the native picker fails", async () => {
    const open = vi.spyOn(Modal.prototype, "open").mockImplementationOnce(() => {
      throw new Error("Cannot open picker");
    });
    onTestFinished(() => open.mockRestore());
    const { modal, onClosed } = picker();
    await waitForAsyncWork(() => expect(onClosed).toHaveBeenCalledOnce());
    expect(notices.at(-1)).toBe("Cannot open picker");
    modal.close();
    expect(onClosed).toHaveBeenCalledOnce();
  });

  it("waits for native dismissal before reporting a programmatic close", async () => {
    const { modal, shows, onClosed } = picker();
    await shows(["recent"]);
    const nativeClose = vi.spyOn(Modal.prototype, "close").mockImplementation(() => {});
    onTestFinished(() => nativeClose.mockRestore());
    modal.close();
    modal.close();
    expect(nativeClose).toHaveBeenCalledOnce();
    expect(onClosed).not.toHaveBeenCalled();
    modal.onClose();
    modal.close();
    expect(onClosed).toHaveBeenCalledOnce();
  });

  it.each(["resolved", "rejected"])("stays closed when a dismissed initial load is %s", async (result) => {
    const pending = deferred<readonly AppServerThread[]>();
    const { modal, display, onClosed } = picker(() => pending.promise);
    modal.close();
    const noticeCount = notices.length;
    if (result === "resolved") pending.resolve([recent]);
    else pending.reject(new Error("Offline"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    modal.close();
    expect(display).not.toHaveBeenCalled();
    expect(notices).toHaveLength(noticeCount);
    expect(onClosed).toHaveBeenCalledOnce();
  });
});
