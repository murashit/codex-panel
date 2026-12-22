// @vitest-environment jsdom
/**
 * Paging and search can reach a later conversation without losing an unsent draft in another panel.
 *
 * ```ts
 * surface.activateThread(id) // → the next message goes to the opened conversation
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { Modal, SuggestModal } from "obsidian";
import { vi } from "vitest";
import type { ClientRequestParams } from "../src/app-server/connection/rpc-messages";
import type { Thread } from "../src/domain/threads/model";
import { CodexThreadsView } from "../src/features/threads/view/view.obsidian";
import { composerElement, connectedClient, resumedThread, submitComposerByEnter } from "./features/chat/host/view-connection-harness";
import { Scope } from "./mocks/obsidian";
import { definition } from "./find-conversation.model";
import { attachTestPanel, connectServer, setupPluginRuntimeIntegration } from "./plugin-runtime.integration.fixture";
import { flushPromises } from "./settings/test-support";
import { appServerAgentMessageFixture, appServerCompletedTurnFixture } from "./support/app-server-records";
import { installObsidianDomShims } from "./support/dom";
import { leaf, pluginWithLeaves } from "./support/plugin-fixtures";
import { threadListClient, threadListRecord } from "./support/thread-catalog";

installObsidianDomShims();
setupPluginRuntimeIntegration();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/threads/view/view.obsidian.ts#navigateThreads",
    "src/features/threads/view/shell.dom.tsx#ThreadsViewShell",
    "src/features/threads/ui/thread-rows.dom.tsx#ThreadRow",
    "src/features/chat/host/shell/render.dom.tsx#ChatPanelToolbarRegion",
    "src/features/chat/ui/header/header.tsx#ConversationHeader",
    "src/features/chat/host/toolbar/actions.ts#createToolbarUiActions",
    "src/shared/ui/roving-actions.dom.tsx#RovingActions.move",
    "src/shared/ui/nav-row.dom.tsx#NavRow",
    "src/features/chat/host/toolbar/view-projection.ts#selectChatPanelToolbar",
    "src/features/chat/host/toolbar/view-projection.ts#projectChatPanelToolbar",
    "src/features/chat/host/session/session.ts#ChatPanelSession.openPanelSnapshot",
    "src/features/threads/picker/modal.obsidian.ts#ThreadPickerModal.start",
    "src/features/threads/view/session.ts#ThreadsViewSession.loadMore",
    "src/features/threads/picker/modal.obsidian.ts#ThreadPickerModal.onOpen",
    "src/features/threads/picker/modal.obsidian.ts#ThreadPickerModal.handleInputKeydown",
    "src/features/threads/picker/modal.obsidian.ts#ThreadPickerModal.getSuggestions",
    "src/features/threads/picker/modal.obsidian.ts#ThreadPickerModal.renderSuggestion",
    "src/features/threads/picker/modal.obsidian.ts#ThreadPickerModal.onChooseSuggestion",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.fetchActiveThreadSearch",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.loadMoreActiveThreads",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.hasMoreActiveThreads",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.projectObservedActiveThreadsResult",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.watchActiveThreadSearch",
  ],
  async driver(route, observe) {
    const history = appServerCompletedTurnFixture([appServerAgentMessageFixture("answer", "Saved research answer")]);
    const recent = threadListRecord({ id: "recent", name: "Recent", updatedAt: 2 });
    const older = threadListRecord({ id: "older", name: "Older research", historyMode: "legacy", turns: [history] });
    let refuse = route === "retry next page";
    const list = threadListClient(async (_archived, cursor) => {
      if (!cursor) return { data: route.includes("search") ? [] : [recent], nextCursor: "older-page" };
      if (cursor !== "older-page") throw new Error("Unknown page");
      if (refuse) {
        refuse = false;
        throw new Error("Page temporarily unavailable");
      }
      return [older];
    });
    const sent: string[][] = [];
    const client = connectedClient({
      "thread/list": vi.fn((raw: unknown) => list.request("thread/list", raw as ClientRequestParams<"thread/list">)),
      "thread/resume": vi.fn(async (raw: unknown) => {
        const { threadId } = raw as ClientRequestParams<"thread/resume">;
        return resumedThread(threadId, threadId === older.id ? older : recent);
      }),
      "thread/turns/list": vi.fn(async (raw: unknown) => ({
        data: (raw as ClientRequestParams<"thread/turns/list">).threadId === older.id ? [history] : [],
        nextCursor: null,
      })),
      "turn/start": vi.fn(async (raw: unknown) => {
        const { threadId, input } = raw as ClientRequestParams<"turn/start">;
        sent.push([threadId, input.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("")]);
        return { turn: { id: "continued" } };
      }),
    });
    connectServer.mockReturnValue(client);
    const chatLeaf = leaf(),
      availableLeaf = leaf(),
      threadsLeaf = leaf();
    const plugin = await pluginWithLeaves([chatLeaf, availableLeaf], { threadsLeaves: [threadsLeaf] });
    const panel = attachTestPanel(plugin, chatLeaf);
    const available = attachTestPanel(plugin, availableLeaf);
    const revealedPanel = () => {
      const revealed = vi.mocked(plugin.app.workspace.revealLeaf).mock.lastCall?.[0]?.view;
      return [panel, available].find((view) => view === revealed);
    };
    const threads = new CodexThreadsView(
      { ...threadsLeaf, app: plugin.app, containerEl: document.createElement("div") } as never,
      plugin.runtime,
    );
    threadsLeaf.view = threads;
    document.body.append(panel.containerEl, available.containerEl, threads.containerEl);
    const buttons = () => Array.from(threads.containerEl.querySelectorAll<HTMLElement>(".codex-panel-threads__row-title"));
    const titles = () => buttons().map((button) => button.textContent);
    const more = () => threads.containerEl.querySelector<HTMLButtonElement>(".codex-panel-threads__load-more");
    const opened = vi.spyOn(Modal.prototype, "open");
    try {
      await panel.onOpen();
      await available.onOpen();
      await threads.onOpen();
      await flushPromises();
      observe("first page", titles());
      if (route !== "retry next page") {
        vi.mocked(plugin.app.workspace.getActiveViewOfType).mockReturnValue(panel);
        vi.mocked(plugin.app.workspace.getMostRecentLeaf).mockReturnValue(chatLeaf as never);
        panel.surface.setComposerText("Unsent draft A");
        await flushPromises();
      }
      if (route === "retry next page" || route === "load next page" || route === "toolbar list") {
        if (route === "retry next page") {
          more()?.click();
          await flushPromises();
          buttons()
            .find((button) => button.textContent === "Recent")
            ?.click();
          await flushPromises();
          observe("failed expansion", {
            rows: titles(),
            opened: revealedPanel()?.surface.openPanelSnapshot().threadId,
            canRetry: more()?.disabled === false,
          });
        }
        more()?.click();
        await flushPromises();
        observe(route === "retry next page" ? "retried page" : "loaded page", titles());
        if (route === "toolbar list") {
          Scope.press(panel.scope, "F6");
          if (document.activeElement instanceof HTMLElement) document.activeElement.click();
          await flushPromises();
          for (const key of ["ArrowDown", "ArrowDown", "Enter"]) Scope.press(panel.scope, key);
        } else if (route === "load next page") {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          Scope.press(threads.scope, "Home");
          Scope.press(threads.scope, "ArrowDown");
          Scope.press(threads.scope, "Enter");
        } else {
          buttons()
            .find((button) => button.textContent === "Older research")
            ?.click();
        }
      } else {
        plugin.runtime.openThreadPicker();
        await flushPromises();
        const picker = opened.mock.contexts.find((modal): modal is SuggestModal<Thread> => modal instanceof SuggestModal);
        if (!picker) {
          observe("search results", []);
          return;
        }
        picker.inputEl.value = "older research";
        const errors: string[] = [];
        const report = (error: ErrorEvent) => {
          errors.push(error.message);
          error.preventDefault();
        };
        window.addEventListener("error", report);
        try {
          picker.inputEl.dispatchEvent(new Event("input"));
        } finally {
          window.removeEventListener("error", report);
        }
        if (errors.length) {
          observe("search results", { errors });
          picker.close();
          return;
        }
        await flushPromises();
        const results = await picker.getSuggestions(picker.inputEl.value);
        observe(
          "search results",
          results.map((row) => {
            const el = document.createElement("div");
            picker.renderSuggestion(row, el);
            return row.name && el.textContent.includes(row.name) ? row.name : null;
          }),
        );
        if (route === "search in available panel") {
          picker.inputEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
        } else if (results[0]) picker.onChooseSuggestion(results[0], new KeyboardEvent("keydown", { key: "Enter" }));
        picker.close();
      }
      await flushPromises();
      const destination = revealedPanel();
      if (route !== "retry next page")
        observe("chosen panel and remaining draft", {
          opened: destination === panel ? "A" : destination === available ? "B" : null,
          panels: [panel, available].map((view) => [view.surface.openPanelSnapshot().threadId, composerElement(view).value]),
        });
      if (!destination) {
        observe("continue", "no panel opened");
        return;
      }
      const restored = destination.containerEl.textContent?.includes("Saved research answer") === true;
      destination.surface.setComposerText("Continue the research");
      await submitComposerByEnter(destination);
      await flushPromises();
      observe("continue", { opened: revealedPanel()?.surface.openPanelSnapshot().threadId, restored, sent });
    } finally {
      opened.mockRestore();
      await threads.onClose();
      threads.containerEl.remove();
      panel.containerEl.remove();
      available.containerEl.remove();
    }
  },
});
