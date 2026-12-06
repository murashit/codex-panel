import { setImmediate as nextTurn } from "node:timers/promises";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ThreadRenameEditorHost } from "../../../../src/features/threads/ui/thread-rename-editor";
import { deferred } from "../../../support/async";
import { fixture } from "./thread-rename-editor.fixture";
import { expectedHistory } from "./thread-rename-editor.model";

oracleProperty({
  id: "title.editor-generation",
  owns: ["src/features/threads/ui/thread-rename-editor.ts"],
  law: {
    statement: "Archiving retires only that row, and its late generation cannot replace a live editor.",
    authority: "Thread list editor ownership",
    limits: "Late generated success or rejection.",
  },
  histories: [true, false],
  model: expectedHistory,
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
  check: (_, trace, expected) => differs("trace", "title.editor-generation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "archived editor resurrected",
      law: "title.editor-generation",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "editors", value: [true, "editing"] }],
    },
  ],
});
