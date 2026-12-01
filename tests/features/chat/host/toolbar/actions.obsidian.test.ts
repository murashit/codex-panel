// @vitest-environment jsdom

import { act } from "preact/test-utils";
import { describe, expect, it, vi } from "vitest";
import { waitForAsyncWork } from "../../../../support/async";
import {
  chatHost,
  connectedClient,
  openedChatView,
  requiredButton,
  setupViewConnectionHarness,
  threadFixture,
} from "../view-connection-harness";

describe("chat toolbar", () => {
  setupViewConnectionHarness();

  it.each(["chat actions", "status"])("opens and closes %s from its toolbar button", async (menu) => {
    const { containerEl } = await openedChatView(connectedClient());
    const toggle = (verb: string) => requiredButton(containerEl, `[aria-label="${verb} ${menu}"]`);
    toggle("Show").click();
    await waitForAsyncWork(() => expect(containerEl.querySelector("[data-codex-panel-toolbar-panel]")).not.toBeNull());
    toggle("Hide").click();
    await waitForAsyncWork(() => expect(containerEl.querySelector("[data-codex-panel-toolbar-panel]")).toBeNull());
  });

  it("dismisses archive confirmation inside history and closes history on a pointer in another panel", async () => {
    const client = connectedClient({
      "thread/list": vi.fn().mockResolvedValue({ data: [threadFixture("listed")], nextCursor: null }),
    });
    const { containerEl, surface } = await openedChatView(client);
    const secondPanel = await openedChatView(client);
    await surface.connect();
    requiredButton(containerEl, '[aria-label="Show thread list"]').click();
    const archive = () => requiredButton(containerEl, '[aria-label="Archive thread"]');
    await vi.waitFor(() => expect(archive().disabled).toBe(false));
    archive().click();
    const confirm = () => requiredButton(containerEl, '[aria-label="Archive thread without saving"]');
    await waitForAsyncWork(() => expect(confirm().disabled).toBe(false));
    await pointerDown(confirm());
    expect(confirm().isConnected).toBe(true);

    requiredButton(containerEl, '[aria-label="Hide thread list"]').dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await waitForAsyncWork(() => expect(containerEl.querySelector(".codex-panel__archive-confirm")).toBeNull());
    expect(archive().isConnected).toBe(true);

    await pointerDown(requiredButton(secondPanel.containerEl, '[aria-label="Show thread list"]'));
    expect(containerEl.querySelector("[data-codex-panel-toolbar-panel]")).toBeNull();
  });

  it("keeps history open during inline rename when the pointer leaves the toolbar", async () => {
    const { containerEl, surface } = await openedChatView(
      connectedClient({
        "thread/list": vi.fn().mockResolvedValue({ data: [threadFixture("listed")], nextCursor: null }),
      }),
    );
    await surface.connect();
    requiredButton(containerEl, '[aria-label="Show thread list"]').click();
    const rename = () => requiredButton(containerEl, '[aria-label="Rename thread"]');
    await vi.waitFor(() => expect(rename().disabled).toBe(false));
    rename().click();
    const editor = () => containerEl.querySelector(".codex-panel__thread-rename-input");
    await waitForAsyncWork(() => expect(editor()).not.toBeNull());
    await pointerDown(document.body);
    expect(editor()).not.toBeNull();
  });

  it("keeps header archive confirmation on its buttons, including while history is open", async () => {
    const view = await openedChatView(
      connectedClient({
        "thread/list": vi.fn().mockResolvedValue({ data: [threadFixture("thread-1")], nextCursor: null }),
      }),
    );
    await view.surface.activateThread("thread-1", { focus: false });
    await vi.waitFor(() => expect(view.containerEl.querySelector('[aria-label="Archive thread"]')).not.toBeNull());
    const header = view.containerEl.querySelector(".codex-panel__conversation-header");
    if (!header) throw new Error("Missing conversation header");
    for (const showHistory of [false, true]) {
      if (showHistory) requiredButton(view.containerEl, '[aria-label="Show thread list"]').click();
      requiredButton(header, '[aria-label="Archive thread"]').click();
      const confirm = () => requiredButton(header, '[aria-label="Archive thread without saving"]');
      await waitForAsyncWork(() => expect(confirm().disabled).toBe(false));
      await pointerDown(confirm());
      expect(confirm().isConnected).toBe(true);
      expect(!!view.containerEl.querySelector('[aria-label="Hide thread list"]')).toBe(showHistory);

      document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      await waitForAsyncWork(() => expect(header.querySelector('[aria-label="Archive thread without saving"]')).toBeNull());
    }
  });

  it("copies the current thread and latest server diagnostics from the open status menu", async () => {
    const host = chatHost();
    const view = await openedChatView(connectedClient(), { host });
    await view.surface.activateThread("thread-1", { focus: false });
    requiredButton(view.containerEl, '[aria-label="Show status"]').click();
    const copy = await vi.waitFor(() => {
      const item = [...view.containerEl.querySelectorAll<HTMLElement>(".codex-panel__status-panel-item")].find(
        (element) => element.textContent === "Copy debug details",
      );
      if (!item) throw new Error("Missing Copy debug details");
      return item;
    });
    await host.toolInventoryQueries.ensure("thread-1");
    host.toolInventoryQueries.handleMcpStartupStatusUpdated({
      name: "notes",
      threadId: "thread-1",
      environmentId: "work",
      status: "failed",
      error: "offline",
      failureReason: null,
    });
    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
    try {
      copy.click();
      const details = writeText.mock.calls[0]?.[0];
      if (!details) throw new Error("Expected copied debug details");
      expect(JSON.parse(details)).toMatchObject({
        vaultPath: "/vault",
        configuredCommand: "codex",
        activeThreadId: "thread-1",
        connection: {
          connected: true,
          serverDiagnostics: {
            mcpServers: [
              { name: "notes", environmentId: "work", connectionStatus: "failed", authStatus: null, toolCount: null, message: "offline" },
            ],
          },
        },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

async function pointerDown(target: EventTarget): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
}
