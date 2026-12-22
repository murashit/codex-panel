/**
 * Rename reads history only on request. A suggestion stays in the originating row's draft until saved.
 *
 * ```ts
 * editor.autoName("orchard") // → archiving orchard retires its pending suggestion
 * ```
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ThreadRenameEditorHost } from "../../../../src/features/threads/ui/thread-rename-editor";
import { deferred } from "../../../support/async";
import { fixture, savedConversationTitleFixture } from "./thread-rename-editor.fixture";
import { definition } from "./thread-rename-editor.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/threads/ui/thread-rename-editor.ts",
    "src/features/threads/app-server/workflow-adapters.ts#createThreadTitleAdapter",
    "src/features/threads/app-server/workflow-adapters.ts#readPersistedTitleContext",
  ],
  async driver(history, observe) {
    if (history === "new conversation") {
      const { editor, persistedContext, generateTitle, reportError } = savedConversationTitleFixture();
      try {
        editor.start("orchard");
        editor.start("new");
        await nextTurn();
        const reads = () => persistedContext.mock.calls.map(([id]) => id);
        observe("before request", reads());
        editor.updateDraft("new", "My title");
        editor.autoName("new");
        await nextTurn();
        const state = editor.drafts.value.get("new");
        observe("empty conversation", {
          reads: reads(),
          generated: generateTitle.mock.calls.length > 0,
          reported: reportError.mock.calls.length > 0,
          draft: state?.draft,
          editing: state?.kind === "editing",
        });
      } finally {
        editor.invalidate();
      }
      return;
    }
    if (history === "suggest for orchard" || history === "suggest for harbor") {
      const [id, other] = history === "suggest for orchard" ? (["orchard", "harbor"] as const) : (["harbor", "orchard"] as const);
      const { editor, renameThread } = savedConversationTitleFixture();
      const writes = () => renameThread.mock.calls.map(([threadId, title]) => [threadId, title]);
      try {
        editor.start("orchard");
        editor.start("harbor");
        editor.updateDraft(other, "My draft");
        await nextTurn();
        editor.autoName(id);
        await nextTurn();
        const selected = editor.drafts.value.get(id)?.draft ?? "";
        observe("suggestion shown", { selected, other: editor.drafts.value.get(other)?.draft, writes: writes() });
        editor.save(id, selected);
        await nextTurn();
        observe("suggestion saved", writes());
      } finally {
        editor.invalidate();
      }
      return;
    }
    const generated = deferred<string>();
    const generateTitle = vi.fn<ThreadRenameEditorHost["generateTitle"]>(() => generated.promise);
    const failures: unknown[] = [];
    const renamed: [string, string][] = [];
    const { editor } = fixture({
      reportError: (error) => failures.push(error instanceof Error ? error.message : error),
      renameThread: async (id, title) => {
        renamed.push([id, title]);
      },
      generateTitle,
      persistedContext: async () => {
        if (history === "history lookup fails") throw new Error("Conversation history is unavailable");
        return { userRequest: "Request", assistantResponse: "Answer" };
      },
    });
    if (history === "history lookup fails") {
      editor.start("other");
      editor.updateDraft("other", "My title");
      await nextTurn();
      editor.autoName("other");
      await nextTurn();
      const state = editor.drafts.value.get("other");
      observe("suggestion unavailable", {
        draft: state?.draft,
        reported: failures.length > 0,
        generated: generateTitle.mock.calls.length !== 0,
      });
      editor.save("other", "My title");
      await nextTurn();
      observe("manual save", { renamed, closed: !editor.drafts.value.has("other") });
      return;
    }
    if (history === "current generation fails") {
      editor.start("other");
      editor.updateDraft("other", "Manual title");
      await nextTurn();
      editor.autoName("other");
      generated.reject(new Error("Title unavailable"));
      await nextTurn();
      const recovered = editor.drafts.value.get("other");
      observe("generation failure", { draft: recovered?.draft, editing: recovered?.kind === "editing", failures });
      editor.save("other", "Manual title");
      await nextTurn();
      observe("manual save", { renamed, closed: !editor.drafts.value.has("other") });
      return;
    }
    editor.start("archived");
    editor.start("other");
    editor.updateDraft("other", "My unsaved title");
    await nextTurn();
    editor.autoName("archived");
    await nextTurn();
    editor.invalidate("archived");

    observe("retired", generateTitle.mock.calls[0]?.[1].aborted);
    if (history) generated.resolve("Late title");
    else generated.reject(new Error("obsolete"));
    await nextTurn();
    const other = editor.drafts.value.get("other");
    observe("editors", [editor.drafts.value.has("archived"), other?.kind, other?.draft]);
  },
});
