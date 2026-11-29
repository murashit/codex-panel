import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import type { ThreadTitleContext } from "../../../../../src/domain/threads/title";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import {
  createThreadRenameEditorActions,
  type ThreadRenameEditorActions,
  type ThreadRenameEditorActionsHost,
} from "../../../../../src/features/chat/host/session/rename-editor";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";

describe("ThreadRenameEditorActions", () => {
  it("starts an untitled thread with a blank rename draft, then edits and cancels it", () => {
    const { actions, sessionActor } = actionsFixture({ threads: [{ ...threadFixture("thread"), preview: "" }] });

    actions.start("thread");
    expect(sessionActor.getSnapshot().context.ui.rename).toMatchObject({ threadId: "thread", draft: "", kind: "editing" });
    actions.updateDraft("thread", "New name");

    expect(sessionActor.getSnapshot().context.ui.rename).toMatchObject({ threadId: "thread", draft: "New name", kind: "editing" });
    actions.cancel("thread");
    expect(sessionActor.getSnapshot().context.ui.rename).toEqual({ kind: "idle" });
  });

  it("aborts auto-name when rename moves to another thread", async () => {
    const { generatedTitle, generateThreadTitle, generationSignal } = pendingTitleGeneration();
    const { actions, sessionActor } = actionsFixture({
      threads: [threadFixture("thread"), { ...threadFixture("other"), preview: "Other preview" }],
      generateThreadTitle,
    });
    actions.start("thread");
    await flushPromises();
    const autoName = actions.autoNameDraft("thread");
    await Promise.resolve();
    actions.start("other");

    expect(generationSignal()?.aborted).toBe(true);
    expect(sessionActor.getSnapshot().context.ui.rename).toMatchObject({ threadId: "other", draft: "Other preview", kind: "editing" });
    generatedTitle.resolve("Stale generated title");
    await autoName;
    expect(sessionActor.getSnapshot().context.ui.rename).toMatchObject({ threadId: "other", draft: "Other preview", kind: "editing" });
  });

  it("does not revive rename preparation after cancellation while connection is pending", async () => {
    const connection = deferred<undefined>();
    const generateThreadTitle = vi.fn().mockResolvedValue("Generated title");
    const { actions, sessionActor } = actionsFixture({
      ensureConnected: vi.fn(() => connection.promise),
      generateThreadTitle,
    });

    actions.start("thread");
    await flushPromises();
    const autoName = actions.autoNameDraft("thread");
    actions.cancel("thread");
    connection.resolve(undefined);
    await autoName;

    expect(generateThreadTitle).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.ui.rename).toEqual({ kind: "idle" });
  });

  it("blocks cancellation while a rename save is pending", async () => {
    const connection = deferred<undefined>();
    const renameThreadRequest = vi.fn().mockResolvedValue(true);
    const { actions, sessionActor } = actionsFixture({
      ensureConnected: vi.fn(() => connection.promise),
      renameThread: renameThreadRequest,
    });

    actions.start("thread");
    const save = actions.save("thread", "Saved title");
    actions.cancel("thread");
    expect(sessionActor.getSnapshot().context.ui.rename).toMatchObject({ threadId: "thread", draft: "Thread preview", kind: "saving" });
    connection.resolve(undefined);
    await save;

    expect(renameThreadRequest).toHaveBeenCalledExactlyOnceWith("thread", "Saved title", { shouldStart: expect.any(Function) });
    expect(sessionActor.getSnapshot().context.ui.rename).toEqual({ kind: "idle" });
  });

  it.each([
    { boundary: "connection", message: "Could not connect." },
    { boundary: "rename", message: "Rename failed." },
  ])("keeps the draft and reports a $boundary failure while saving", async ({ boundary, message }) => {
    const addSystemMessage = vi.fn();
    const ensureConnected = vi.fn().mockResolvedValue(undefined);
    const renameThread = vi.fn().mockResolvedValue(true);
    if (boundary === "connection") ensureConnected.mockRejectedValue(new Error(message));
    else renameThread.mockRejectedValue(new Error(message));
    const { actions, sessionActor } = actionsFixture({ ensureConnected, renameThread, addSystemMessage });

    actions.start("thread");
    actions.updateDraft("thread", "Unsaved draft");
    await actions.save("thread", "Unsaved draft");

    expect(sessionActor.getSnapshot().context.ui.rename).toMatchObject({ threadId: "thread", draft: "Unsaved draft", kind: "editing" });
    expect(addSystemMessage).toHaveBeenCalledWith(message);
    expect(renameThread).toHaveBeenCalledTimes(boundary === "connection" ? 0 : 1);
  });

  it("keeps preparing auto-name while a rename save is in flight", async () => {
    const context = deferred<ThreadTitleContext | null>();
    const saved = deferred<boolean>();
    const readyContext = { userRequest: "Name this thread.", assistantResponse: "Done." };
    const resolveThreadTitleContext = vi.fn().mockReturnValue(context.promise);
    const generateThreadTitle = vi.fn().mockResolvedValue("Generated title");
    const { actions, sessionActor } = actionsFixture({
      renameThread: vi.fn(() => saved.promise),
      resolveThreadTitleContext,
      generateThreadTitle,
    });

    actions.start("thread");
    await flushPromises();
    expect(resolveThreadTitleContext).toHaveBeenCalledExactlyOnceWith("thread");

    const saving = actions.save("thread", "Unsaved draft");
    await flushPromises();
    actions.updateDraft("thread", "Changed while saving");
    context.resolve(readyContext);
    await flushPromises();
    expect(sessionActor.getSnapshot().context.ui.rename.kind).toBe("saving");
    saved.reject(new Error("Rename failed."));
    await saving;
    await flushPromises();
    expect(resolveThreadTitleContext).toHaveBeenCalledOnce();

    await actions.autoNameDraft("thread");
    expect(generateThreadTitle).toHaveBeenCalledWith(readyContext, expect.any(AbortSignal));
    expect(sessionActor.getSnapshot().context.ui.rename).toMatchObject({ threadId: "thread", draft: "Generated title", kind: "editing" });
  });

  it("does not report a delayed save failure after the edit is invalidated", async () => {
    const saved = deferred<boolean>();
    const addSystemMessage = vi.fn();
    const renameThread = vi.fn<ThreadRenameEditorActionsHost["renameThread"]>(() => saved.promise);
    const { actions, sessionActor } = actionsFixture({
      renameThread,
      addSystemMessage,
    });

    actions.start("thread");
    const save = actions.save("thread", "Old draft");
    await flushPromises();
    const shouldStart = renameThread.mock.calls[0]?.[2]?.shouldStart;
    if (!shouldStart) throw new Error("Expected inline rename validity to be forwarded");
    expect(shouldStart()).toBe(true);

    actions.invalidate();
    expect(shouldStart()).toBe(false);
    actions.start("thread");
    actions.updateDraft("thread", "New draft");
    saved.reject(new Error("Stale rename failed."));
    await save;

    expect(sessionActor.getSnapshot().context.ui.rename).toMatchObject({ threadId: "thread", draft: "New draft", kind: "editing" });
    expect(addSystemMessage).not.toHaveBeenCalled();
  });

  it.each(["cancel", "invalidate"] as const)(
    "keeps newer auto-name work pending after %s retires the previous generation",
    async (action) => {
      const firstTitle = deferred<string>();
      const secondTitle = deferred<string>();
      const generateThreadTitle = vi
        .fn<ThreadRenameEditorActionsHost["generateThreadTitle"]>()
        .mockReturnValueOnce(firstTitle.promise)
        .mockReturnValueOnce(secondTitle.promise);
      const { actions, sessionActor } = actionsFixture({ generateThreadTitle });

      actions.start("thread");
      await flushPromises();
      const first = actions.autoNameDraft("thread");
      await vi.waitFor(() => expect(generateThreadTitle).toHaveBeenCalledTimes(1));
      expect(generateThreadTitle).toHaveBeenCalledWith(
        { userRequest: "Please name this.", assistantResponse: "Done." },
        expect.any(AbortSignal),
      );
      expect(generateThreadTitle.mock.calls[0]?.[1].aborted).toBe(false);
      if (action === "cancel") actions.cancelAutoName("thread");
      else {
        actions.invalidate();
        actions.start("thread");
        await flushPromises();
      }
      expect(generateThreadTitle.mock.calls[0]?.[1].aborted).toBe(true);
      expect(sessionActor.getSnapshot().context.ui.rename).toMatchObject({ threadId: "thread", draft: "Thread preview", kind: "editing" });
      const second = actions.autoNameDraft("thread");
      await vi.waitFor(() => expect(generateThreadTitle).toHaveBeenCalledTimes(2));

      firstTitle.resolve("Cancelled title");
      await first;

      expect(sessionActor.getSnapshot().context.ui.rename).toMatchObject({
        threadId: "thread",
        draft: "Thread preview",
        kind: "generating",
      });
      secondTitle.resolve("Current title");
      await second;
      expect(sessionActor.getSnapshot().context.ui.rename).toMatchObject({ threadId: "thread", draft: "Current title", kind: "editing" });
    },
  );
});

function actionsFixture(
  overrides: Partial<Pick<ThreadRenameEditorActionsHost, "ensureConnected" | "addSystemMessage">> & {
    renameThread?: ThreadRenameEditorActionsHost["renameThread"];
    generateThreadTitle?: ThreadRenameEditorActionsHost["generateThreadTitle"];
    resolveThreadTitleContext?: ThreadRenameEditorActionsHost["resolveThreadTitleContext"];
    threads?: Thread[];
  } = {},
): ThreadRenameEditorActionsHost & { actions: ThreadRenameEditorActions } {
  const sessionActor = createChatSessionActor();
  const threads = overrides.threads ?? [threadFixture("thread")];
  const host = {
    sessionActor,
    ensureConnected: overrides.ensureConnected ?? vi.fn().mockResolvedValue(undefined),
    addSystemMessage: overrides.addSystemMessage ?? vi.fn(),
    threadById: (threadId: string) => threads.find((thread) => thread.id === threadId),
    renameThread: overrides.renameThread ?? vi.fn().mockResolvedValue(true),
    resolveThreadTitleContext:
      overrides.resolveThreadTitleContext ?? vi.fn().mockResolvedValue({ userRequest: "Please name this.", assistantResponse: "Done." }),
    generateThreadTitle: overrides.generateThreadTitle ?? vi.fn().mockResolvedValue("Generated title"),
  } satisfies ThreadRenameEditorActionsHost;
  return { ...host, actions: createThreadRenameEditorActions(host) };
}

function threadFixture(id: string): Thread {
  return panelThreadFixture({
    id,
    preview: "Thread preview",
  });
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function pendingTitleGeneration() {
  const generatedTitle = deferred<string>();
  let signal: AbortSignal | undefined;
  const generateThreadTitle = vi.fn<ThreadRenameEditorActionsHost["generateThreadTitle"]>((_context, generationSignal) => {
    signal = generationSignal;
    return generatedTitle.promise;
  });
  return { generatedTitle, generateThreadTitle, generationSignal: () => signal };
}
