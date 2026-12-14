import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { createThreadRenameEditorActions } from "../../../../../src/features/chat/host/session/rename-editor";
import type { ThreadMutationCommands } from "../../../../../src/features/threads/workflows/thread-mutation-commands";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { resumeSession } from "../../support/activation-event";

it("begins a fresh edit on the same thread immediately after its UI resets during a save", async () => {
  const pending = deferred();
  const renameThread = vi.fn<ThreadMutationCommands["renameThread"]>(() => pending.promise);
  const reportError = vi.fn();
  const session = createChatSessionActor();
  const thread = panelThreadFixture({ id: "thread" });
  resumeSession(session, thread);
  const editor = createThreadRenameEditorActions(session, {
    threadById: () => thread,
    persistedContext: async () => null,
    generateTitle: async () => null,
    renameThread,
    reportError,
  });
  editor.start(thread.id);
  editor.save(thread.id, "Old title");
  const signal = renameThread.mock.calls[0]?.[2];
  expect(signal?.aborted).toBe(false);
  session.send({ type: "connection.scoped-cleared" });
  resumeSession(session, thread);
  expect(signal?.aborted).toBe(true);
  expect(editor.start(thread.id)).toBe(true);
  editor.updateDraft(thread.id, "Fresh draft");
  pending.reject(new Error("Old save failed"));
  await nextTurn();
  expect(editor.drafts.value.get(thread.id)?.draft).toBe("Fresh draft");
  expect(reportError).not.toHaveBeenCalled();
});
