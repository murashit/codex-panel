// @vitest-environment jsdom

import { Modal } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { sideChatDraft } from "../../../../src/features/chat/application/threads/fork-draft";
import { ThreadTranscript } from "../../../../src/features/chat/domain/thread-stream/transcript";
import { deferred, waitForAsyncWork } from "../../../support/async";
import { sessionFixture } from "../support/state";
import {
  chatHost,
  chatView,
  composerElement,
  connectedClient,
  connectionMockState,
  requiredButton,
  setupViewConnectionHarness,
  submitComposerByEnter,
} from "./view-connection-harness";

describe("fork cancellation", () => {
  setupViewConnectionHarness();

  async function setup(text = "original prompt", client = connectedClient(), sideChat = false) {
    const host = chatHost({ settings: { showToolbar: false } });
    connectionMockState().client = client;
    const view = await chatView({ host });
    await view.onOpen();
    await view.surface.applyForkDraft(
      sideChat
        ? sideChatDraft("source", "Source")
        : {
            draft: {
              kind: "persistent",
              sourceThreadId: "source",
              boundary: { kind: "before-turn", turnId: "last" },
              initialPrompt: "original prompt",
            },
            runtime: sessionFixture().context.runtime,
            display: { history: new ThreadTranscript() },
          },
    );
    view.surface.setComposerText(text);
    await waitForAsyncWork(() => expect(view.containerEl.querySelector(".codex-panel__cancel-fork")).not.toBeNull());
    return { host, view, button: requiredButton(view.containerEl, ".codex-panel__cancel-fork") };
  }

  it.each([false, true])("returns an unedited draft without creating a child (side chat=%s)", async (sideChat) => {
    const open = vi.spyOn(Modal.prototype, "open");
    const client = connectedClient();
    const { host, view, button } = await setup(sideChat ? "" : "original prompt", client, sideChat);
    expect(button.dataset["icon"]).toBe("arrow-left");
    expect(button.getAttribute("aria-label")).toBe("Return to source thread");
    expect(button.type).toBe("button");
    button.click();
    await waitForAsyncWork(() =>
      expect(host.workspace.returnFromForkDraft).toHaveBeenCalledWith("source", expect.any(String), expect.any(Function)),
    );
    expect(open).not.toHaveBeenCalled();
    expect(client.request.mock.calls.some(([method]) => method === "thread/fork")).toBe(false);
    await view.onClose();
  });

  it("explains what discarding the edited draft changes before the reader decides", async () => {
    const dialog = mountedDiscardDialog();
    const { view, button } = await setup("edited prompt");
    try {
      button.click();
      const { contentEl } = await vi.waitFor(dialog);
      // Check the warning the user reads, not the title or the button labels.
      const explanation = [...contentEl.querySelectorAll("p")].map((p) => p.textContent).join(" ");
      expect(explanation).toMatch(/unsent|unsaved|draft/i);
      expect(explanation).toMatch(/edits|changes|text/i);
      expect(explanation).toMatch(/attachment/i);
      expect(explanation).toMatch(/discard|lost|removed/i);
      expect(explanation).toMatch(/(?:source|original) (?:thread|conversation)[^.]*?(?:not (?:be )?changed|unchanged|unaffected|intact)/i);
    } finally {
      await view.onClose();
    }
  });

  it.each(["Keep editing", "Discard and return", "dismiss"])("protects edited input until the user chooses %s", async (choice) => {
    const dialog = mountedDiscardDialog();
    const { host, view, button } = await setup("edited prompt");
    button.click();
    await waitForAsyncWork(() => expect(button.disabled).toBe(true));
    expect(composerElement(view).readOnly).toBe(true);
    await submitComposerByEnter(view);
    expect(host.workspace.returnFromForkDraft).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe("Keep editing");
    if (choice === "dismiss") dialog().close();
    else dialogButton(dialog(), choice).click();
    await waitForAsyncWork(() => expect(button.disabled).toBe(false));
    expect(host.workspace.returnFromForkDraft).toHaveBeenCalledTimes(choice === "Discard and return" ? 1 : 0);
    expect(composerElement(view).value).toBe("edited prompt");
    await view.onClose();
  });

  it("keeps the draft when the source cannot be opened and permits retry", async () => {
    const resume = vi.fn().mockRejectedValue(new Error("source unavailable"));
    const { host, view, button } = await setup("original prompt", connectedClient({ "thread/resume": resume }));
    vi.mocked(host.workspace.returnFromForkDraft).mockImplementation((threadId) => view.surface.activateThread(threadId));
    button.click();
    await waitForAsyncWork(() => expect(host.workspace.returnFromForkDraft).toHaveBeenCalledOnce());
    await waitForAsyncWork(() => expect(button.disabled).toBe(false));
    expect(resume).toHaveBeenCalledOnce();
    expect(view.getDisplayText()).toBe("Fork draft");
    expect(composerElement(view).value).toBe("original prompt");
    button.click();
    await waitForAsyncWork(() => expect(host.workspace.returnFromForkDraft).toHaveBeenCalledTimes(2));
    await view.onClose();
  });

  it("enables Cancel after a slash command completes with the draft still empty", async () => {
    const pending = deferred<unknown>();
    const client = connectedClient({ "mcpServerStatus/list": vi.fn(() => pending.promise) });
    const { view, button } = await setup("/tools", client);
    await submitComposerByEnter(view);
    await waitForAsyncWork(() => expect(button.disabled).toBe(true));
    expect(composerElement(view).value).toBe("");
    expect(view.containerEl.textContent).not.toContain("Codex capabilities");
    pending.resolve({
      data: [{ name: "codex_apps", tools: { "github.search": {}, "gmail.read": {} }, runtimeStatus: "connected", authStatus: "oAuth" }],
      nextCursor: null,
    });
    await waitForAsyncWork(() => expect(button.disabled).toBe(false));
    expect(view.containerEl.textContent).toContain("github, gmail");
    expect(composerElement(view).value).toBe("");
    await view.onClose();
  });

  it("disables cancellation during fork creation and restores it after creation fails", async () => {
    const pending = deferred<never>();
    const fork = vi.fn(() => pending.promise);
    const { host, view, button } = await setup("original prompt", connectedClient({ "thread/fork": fork }));
    await submitComposerByEnter(view);
    await waitForAsyncWork(() => expect(fork).toHaveBeenCalledOnce());
    await waitForAsyncWork(() => expect(button.disabled).toBe(true));
    button.click();
    expect(host.workspace.returnFromForkDraft).not.toHaveBeenCalled();
    pending.reject(new Error("source unavailable"));
    await waitForAsyncWork(() => expect(button.disabled).toBe(false));
    expect(composerElement(view).value).toBe("original prompt");
    await view.onClose();
  });

  it("does not return after the panel closes during confirmation", async () => {
    const dialog = mountedDiscardDialog();
    const { host, view, button } = await setup("edited prompt");
    button.click();
    const modal = await vi.waitFor(dialog);
    const discard = dialogButton(modal, "Discard and return");
    await view.onClose();
    expect(modal.contentEl.textContent).toBe("");
    discard.click();
    await Promise.resolve();
    expect(host.workspace.returnFromForkDraft).not.toHaveBeenCalled();
  });
});

// Obsidian mounts Modal.contentEl before onOpen focuses its first button.
function mountedDiscardDialog(): () => Modal {
  const open = Modal.prototype.open;
  let modal: Modal | undefined;
  vi.spyOn(Modal.prototype, "open").mockImplementation(function (this: Modal) {
    modal = this;
    document.body.append(this.contentEl);
    open.call(this);
  });
  return () => {
    if (!modal) throw new Error("Missing discard dialog");
    return modal;
  };
}

function dialogButton(dialog: Modal, label: string): HTMLButtonElement {
  const button = [...dialog.contentEl.querySelectorAll("button")].find((entry) => entry.textContent === label);
  if (!button) throw new Error(`Missing ${label} button`);
  return button;
}
