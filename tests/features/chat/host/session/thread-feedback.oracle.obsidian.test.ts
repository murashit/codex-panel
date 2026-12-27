// @vitest-environment jsdom
/**
 * A failed control reports one notice, while a failed slash command reports in its initiating chat.
 * Changing conversations retires stale failures.
 *
 * ```ts
 * threads.setPinned(id, true) // → a failure on the current row produces one notice
 * ```
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { notices } from "../../../../mocks/obsidian";
import { deferred, waitForAsyncWork } from "../../../../support/async";
import { changeInputValue, installObsidianDomShims } from "../../../../support/dom";
import { expectPresent } from "../../../../support/expect-present";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { threadMutationCommandsMock } from "../../../../support/thread-mutations";
import { threadsView } from "../../../threads/view/view.fixture";
import { resumeSession } from "../../support/activation-event";
import { sessionStreamItems } from "../../support/thread-stream";
import { contextConnectionHarness, sessionRuntimeFixture } from "./runtime.fixture";
import { definition } from "./thread-feedback.model";

installObsidianDomShims();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/host/session/runtime.ts#createSessionStatus",
    "src/features/chat/host/session/thread.ts#createSessionThreadFeatures",
    "src/features/chat/host/session/thread.ts#createSessionThreadCommands",
    "src/features/chat/host/toolbar/actions.ts#createToolbarUiActions",
    "src/features/chat/application/slash-commands/execute-thread.ts#reportFailure",
    "src/features/chat/application/threads/thread-commands.ts#createThreadCommands",
    "src/features/threads/view/session.ts",
  ],
  async driver({ action, target, navigation }, observe) {
    const failure = "Storage unavailable";
    const pending = deferred<never>();
    const fail = vi.fn((_operation: string, _id: string) => pending.promise);
    const mutations = threadMutationCommandsMock({
      setThreadPinned: (id) => fail("pin", id),
      renameThread: (id) => fail("rename", id),
      archiveThread: async (id, options) => {
        expect(options?.saveMarkdown).toBe(action === "archive" ? false : undefined);
        return fail("archive", id).catch((error: Error) => ({ kind: "failed" as const, message: error.message, exportedPath: null }));
      },
    });
    const threadTitlePort = { persistedContext: (id: string) => fail("auto-name", id), generateTitle: vi.fn() };
    const origin = panelThreadFixture({ id: "a", name: "Orchard" });
    const other = panelThreadFixture({ id: "b", name: "Harbor" });
    const row = target === "current" ? origin : other;
    const { runtime, sessionActor } = sessionRuntimeFixture({
      environment: {
        plugin: {
          appServerConnection: contextConnectionHarness().connection,
          threadCatalog: { activeThreadsSnapshot: () => [origin, other] },
          threadMutations: mutations,
          threadTitlePort,
        },
      },
    });
    try {
      await runtime.connection.coordinator.ensureConnected();
      resumeSession(sessionActor, origin);
      const start = notices.length;
      const threads = runtime.shell.parts.toolbar.actions.threads;
      let submission: Promise<void> | undefined;
      if (target === "Threads") {
        const view = await threadsView({ mutations });
        view.titlePort.persistedContext.mockImplementation(threadTitlePort.persistedContext);
        await view.view.refresh();
        if (action === "pin") expectPresent(view.button("Pin thread")).click();
        else if (action === "archive") {
          view.openArchive();
          expectPresent(view.button("Archive thread without saving")).click();
        } else {
          await view.openRenameEditor();
          if (action === "auto-name") await view.startAutoName();
          else {
            const field = expectPresent(view.renameField());
            changeInputValue(field, "New name");
            field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
          }
        }
      } else if (action === "/archive" || action === "/rename") {
        runtime.composer.input.setDraft(`${action} ${row.name}${action === "/rename" ? " New name" : ""}`);
        submission = runtime.turn.submitComposer();
      } else if (action === "pin") threads.setPinned(row.id, true);
      else if (action === "archive") threads.archive.confirm(row.id, false);
      else {
        threads.rename.start(row.id);
        if (action === "auto-name") threads.rename.autoName(row.id);
        else threads.rename.save(row.id, "New name");
      }
      await waitForAsyncWork(() =>
        expect(fail).toHaveBeenCalledExactlyOnceWith(action.replace("/", ""), target === "Threads" ? "thread" : row.id),
      );
      if (navigation !== "stay") resumeSession(sessionActor, other);
      if (navigation === "return") resumeSession(sessionActor, origin);
      runtime.composer.input.setDraft("Keep this draft");
      pending.reject(new Error(failure));
      await submission;
      await nextTurn();
      const snapshot = sessionActor.getSnapshot();
      const messages = sessionStreamItems(snapshot).filter((item) => item.role === "system");
      const shown = notices.slice(start);
      observe("failure delivered", { chat: messages.length, notices: shown.length });
      for (const message of messages) expect(message.text).toContain(failure);
      for (const notice of shown) expect(notice).toContain(failure);
      expect(runtime.composer.input.draft).toBe("Keep this draft");
      expect(activeThreadId(snapshot)).toBe(navigation === "switch" ? other.id : origin.id);
    } finally {
      await runtime.dispose(() => undefined);
    }
  },
});
