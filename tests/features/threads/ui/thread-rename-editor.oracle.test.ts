import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ThreadRenameEditorHost } from "../../../../src/features/threads/ui/thread-rename-editor";
import { deferred } from "../../../support/async";
import { fixture } from "./thread-rename-editor.fixture";
import { definition } from "./thread-rename-editor.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/threads/ui/thread-rename-editor.ts"],
  async driver(history, observe) {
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
      persistedContext: async () => ({ userRequest: "Request", assistantResponse: "Answer" }),
    });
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
    editor.invalidate("archived");

    observe("retired", generateTitle.mock.calls[0]?.[1].aborted);
    if (history) generated.resolve("Late title");
    else generated.reject(new Error("obsolete"));
    await nextTurn();
    const other = editor.drafts.value.get("other");
    observe("editors", [editor.drafts.value.has("archived"), other?.kind, other?.draft]);
  },
});
