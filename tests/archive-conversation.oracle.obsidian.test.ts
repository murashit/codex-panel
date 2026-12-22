// @vitest-environment jsdom
/**
 * Archiving with export preserves the transcript. After a failed restore the user can retry and continue
 * without changing the note.
 *
 * ```ts
 * mutations.restoreThread(id) // → the conversation returns to the active list
 * surface.activateThread(id) // → the saved history reopens
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { savedMessages } from "./support/archive-note";
import { vi } from "vitest";
import type { ClientRequestParams } from "../src/app-server/connection/rpc-messages";
import { CodexThreadsView } from "../src/features/threads/view/view.obsidian";
import { CodexPanelSettingTab } from "../src/settings/host/tab.obsidian";
import { definition } from "./archive-conversation.model";
import { connectedClient, resumedThread, submitComposerByEnter } from "./features/chat/host/view-connection-harness";
import { attachTestPanel, connectServer, setupPluginRuntimeIntegration, transport } from "./plugin-runtime.integration.fixture";
import { flushPromises } from "./settings/test-support";
import { appServerAgentMessageFixture, appServerTurnFixture, appServerUserMessageFixture } from "./support/app-server-records";
import { installObsidianDomShims } from "./support/dom";
import { leaf, pluginWithLeaves } from "./support/plugin-fixtures";
import { threadListClient, threadListRecord } from "./support/thread-catalog";

installObsidianDomShims();
setupPluginRuntimeIntegration();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/threads/ui/thread-controls.dom.tsx#ThreadActionControls",
    "src/shared/ui/icon.dom.tsx#IconButton",
    "src/features/chat/host/thread-stream/markdown-renderer.obsidian.ts#ThreadStreamMarkdownRenderer.renderObsidianMarkdown",
    "src/features/threads/workflows/thread-mutation-commands.ts#archiveThread",
    "src/features/threads/workflows/thread-mutation-commands.ts#restoreThread",
    "src/features/threads/app-server/workflow-adapters.ts#createThreadMutationAdapter",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.watchArchivedThreads",
    "src/app-server/query/thread-catalog/thread-catalog.ts#ThreadCatalog.applyThreadCatalogChanges",
    "src/app-server/services/threads.ts#archiveThread",
    "src/app-server/services/threads.ts#restoreArchivedThread",
    "src/app-server/services/threads.ts#readThreadForArchiveExport",
    "src/features/threads/workflows/archive-export.ts#exportArchivedThreadMarkdown",
    "src/settings/host/tab-resources.ts#SettingsTabResources.restoreArchivedThread",
    "src/settings/ui/archived-threads.tsx#ArchivedThreadsContent",
    "src/settings/ui/archived-threads.tsx#ArchivedThreadList",
    "src/settings/ui/archived-threads.tsx#ArchivedThreadRow",
  ],
  async driver(history, observe) {
    const past = appServerTurnFixture({
      id: "prior",
      status: "completed",
      itemsView: "full",
      items: [appServerUserMessageFixture("question", "Which notebook?"), appServerAgentMessageFixture("answer", "The blue notebook.")],
    });
    const research = threadListRecord({ id: "research", name: "Research", historyMode: "legacy", turns: [past] });
    const unrelated = threadListRecord({ id: "other", name: "Unrelated" });
    let archived = false;
    let refuse = history === "retry restore";
    const sends: string[][] = [];
    const list = threadListClient(async (wantsArchived) =>
      wantsArchived ? (archived ? [research] : []) : archived ? [unrelated] : [research, unrelated],
    );
    const client = connectedClient({
      "thread/list": vi.fn((params: unknown) => list.request("thread/list", params as ClientRequestParams<"thread/list">)),
      "thread/turns/list": vi.fn(async (raw: unknown) => {
        const { threadId } = raw as ClientRequestParams<"thread/turns/list">;
        return {
          data: threadId === research.id ? [past] : [],
          nextCursor: null,
        };
      }),
      "thread/read": vi.fn(async (raw: unknown) => {
        const { threadId, includeTurns } = raw as ClientRequestParams<"thread/read">;
        return {
          thread: threadId === research.id ? { ...research, turns: includeTurns ? [past] : [] } : unrelated,
        };
      }),
      "thread/resume": vi.fn(async (raw: unknown) => {
        const { threadId } = raw as ClientRequestParams<"thread/resume">;
        return resumedThread(threadId, threadId === research.id ? research : unrelated);
      }),
      "thread/archive": vi.fn(async (raw: unknown) => {
        const { threadId } = raw as ClientRequestParams<"thread/archive">;
        if (threadId !== research.id) throw new Error("Wrong conversation");
        archived = true;
        transport.emitLine({ method: "thread/archived", params: { threadId } });
        return {};
      }),
      "thread/unarchive": vi.fn(async (raw: unknown) => {
        const { threadId } = raw as ClientRequestParams<"thread/unarchive">;
        if (threadId !== research.id) throw new Error("Wrong conversation");
        if (refuse) {
          refuse = false;
          throw new Error("Cannot restore yet");
        }
        archived = false;
        transport.emitLine({ method: "thread/unarchived", params: { threadId } });
        return { thread: research };
      }),
      "turn/start": vi.fn(async (raw: unknown) => {
        const params = raw as ClientRequestParams<"turn/start">;
        sends.push([params.threadId, params.input.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("")]);
        return { turn: { id: "continued" } };
      }),
    });
    connectServer.mockReturnValue(client);
    const chatLeaf = leaf(),
      threadsLeaf = leaf();
    const plugin = await pluginWithLeaves([chatLeaf], { threadsLeaves: [threadsLeaf] });
    const files = new Map<string, string>();
    const folders = new Set<string>();
    Object.assign(plugin.app.vault, {
      getAbstractFileByPath: (path: string) => (folders.has(path) || files.has(path) ? { path } : null),
      createFolder: async (path: string) => {
        folders.add(path);
      },
      create: async (path: string, content: string) => {
        if (files.has(path)) throw new Error("Note already exists");
        files.set(path, content);
      },
    });
    const panel = attachTestPanel(plugin, chatLeaf);
    const threads = new CodexThreadsView(
      { ...threadsLeaf, app: plugin.app, containerEl: document.createElement("div") } as never,
      plugin.runtime,
    );
    threadsLeaf.view = threads;
    const tab = new CodexPanelSettingTab(plugin.app, plugin, plugin.runtime.settingTabHost());
    document.body.append(panel.containerEl, threads.containerEl);
    const titles = () => Array.from(threads.containerEl.querySelectorAll(".codex-panel-threads__row-title"), (el) => el.textContent).sort();
    const archivedTitles = () =>
      Array.from(tab.containerEl.querySelectorAll(".codex-panel-settings__archived-row .setting-item-name"), (el) => el.textContent).sort();
    const row = () =>
      Array.from(threads.containerEl.querySelectorAll(".codex-panel-threads__row")).find(
        (el) => el.querySelector(".codex-panel-threads__row-title")?.textContent === "Research",
      );
    const restore = () => tab.containerEl.querySelector<HTMLButtonElement>('[aria-label="Restore thread"]');
    try {
      await panel.onOpen();
      await threads.onOpen();
      tab.display();
      await flushPromises();
      row()?.querySelector<HTMLElement>('[aria-label="Archive thread"]')?.click();
      await flushPromises();
      row()?.querySelector<HTMLElement>('[aria-label="Save and archive thread"]')?.click();
      await flushPromises();
      const saved = [...files.entries()];
      const text = saved[0]?.[1] ?? "";
      observe("saved and archived", {
        active: titles(),
        archived: archivedTitles(),
        noteCount: saved.length,
        messages: savedMessages(text),
      });
      restore()?.click();
      await flushPromises();
      if (history === "retry restore") {
        observe("restore refused", {
          active: titles(),
          archived: archivedTitles(),
          retryAvailable: !!restore() && restore()?.getAttribute("aria-disabled") !== "true",
        });
        restore()?.click();
        await flushPromises();
      }
      observe("restored", { active: titles(), archived: archivedTitles() });
      row()?.querySelector<HTMLElement>(".codex-panel-threads__row-title")?.click();
      await flushPromises();
      const previousAnswer = panel.containerEl.textContent?.includes("The blue notebook.");
      panel.surface.setComposerText("Continue research");
      await submitComposerByEnter(panel);
      await flushPromises();
      observe("continue research", {
        thread: panel.surface.openPanelSnapshot().threadId,
        previousAnswer,
        nextSend: sends,
        savedNotePreserved: saved.length === 1 && files.size === 1 && saved.every(([name, body]) => files.get(name) === body),
      });
    } finally {
      tab.hide();
      await threads.onClose();
      panel.containerEl.remove();
      threads.containerEl.remove();
    }
  },
});
