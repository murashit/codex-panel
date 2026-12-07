import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ThreadRenameEditorHost } from "../../../../src/features/threads/ui/thread-rename-editor";
import { deferred } from "../../../support/async";
import { fixture } from "./thread-rename-editor.fixture";
import { definition } from "./thread-rename-editor.model";

oracleProperty({
  ...definition,
  owns: ["src/features/threads/ui/thread-rename-editor.ts"],
  async driver(history, observe) {
    const generated = deferred<string>();
    const generateTitle = vi.fn<ThreadRenameEditorHost["generateTitle"]>(() => generated.promise);
    const { editor } = fixture({
      generateTitle,
      persistedContext: async () => ({ userRequest: "Request", assistantResponse: "Answer" }),
    });
    editor.start("archived");
    editor.start("other");
    await nextTurn();
    editor.autoName("archived");
    editor.invalidate("archived");

    observe("retired", generateTitle.mock.calls[0]?.[1].aborted);
    if (history) generated.resolve("Late title");
    else generated.reject(new Error("obsolete"));
    await nextTurn();
    observe("editors", [editor.drafts.value.has("archived"), editor.drafts.value.get("other")?.kind]);
  },
});
