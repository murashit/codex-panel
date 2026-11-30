import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import type { ThreadTitleContext } from "../../../../../src/domain/threads/title";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import {
  createThreadRenameEditorActions,
  type ThreadRenameEditorActionsHost,
} from "../../../../../src/features/chat/host/session/rename-editor";
import { deferred } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { resumedThreadFixture } from "../../support/activation-event";

describe("ThreadRenameEditorActions", () => {
  it("starts an untitled thread with a blank rename draft, then edits and cancels it", () => {
    const { actions } = actionsFixture({ threads: [{ ...threadFixture("thread"), preview: "" }] });

    actions.start("thread");
    expect(actions.drafts.value.get("thread")).toMatchObject({
      draft: "",
      kind: "editing",
    });
    actions.updateDraft("thread", "New name");

    expect(actions.drafts.value.get("thread")).toMatchObject({
      draft: "New name",
      kind: "editing",
    });
    actions.cancel("thread");
    expect(actions.drafts.value.size).toBe(0);
  });

  it("aborts auto-name when rename moves to another thread", async () => {
    const { generatedTitle, generateThreadTitle, generationSignal } = pendingTitleGeneration();
    const { actions } = actionsFixture({
      threads: [threadFixture("thread"), { ...threadFixture("other"), preview: "Other preview" }],
      generateThreadTitle,
    });
    actions.start("thread");
    await nextTurn();
    const autoName = actions.autoNameDraft("thread");
    await Promise.resolve();
    actions.start("other");

    expect(generationSignal()?.aborted).toBe(true);
    expect(actions.drafts.value.get("other")).toMatchObject({
      draft: "Other preview",
      kind: "editing",
    });
    generatedTitle.resolve("Stale generated title");
    await autoName;
    expect(actions.drafts.value.get("other")).toMatchObject({
      draft: "Other preview",
      kind: "editing",
    });
  });

  it("does not revive rename preparation after cancellation while connection is pending", async () => {
    const connection = deferred<undefined>();
    const generateThreadTitle = vi.fn().mockResolvedValue("Generated title");
    const { actions } = actionsFixture({
      ensureConnected: vi.fn(() => connection.promise),
      generateThreadTitle,
    });

    actions.start("thread");
    await nextTurn();
    const autoName = actions.autoNameDraft("thread");
    actions.cancel("thread");
    connection.resolve(undefined);
    await autoName;

    expect(generateThreadTitle).not.toHaveBeenCalled();
    expect(actions.drafts.value.size).toBe(0);
  });

  it("blocks cancellation while a rename save is pending", async () => {
    const connection = deferred<undefined>();
    const renameThreadRequest = vi.fn().mockResolvedValue(true);
    const { actions } = actionsFixture({
      ensureConnected: vi.fn(() => connection.promise),
      renameThread: renameThreadRequest,
    });

    actions.start("thread");
    const save = actions.save("thread", "Saved title");
    actions.cancel("thread");
    expect(actions.drafts.value.get("thread")).toMatchObject({
      draft: "Thread preview",
      kind: "saving",
    });
    connection.resolve(undefined);
    await save;

    expect(renameThreadRequest).toHaveBeenCalledExactlyOnceWith("thread", "Saved title", { shouldStart: expect.any(Function) });
    expect(actions.drafts.value.size).toBe(0);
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
    const { actions } = actionsFixture({ ensureConnected, renameThread, addSystemMessage });

    actions.start("thread");
    actions.updateDraft("thread", "Unsaved draft");
    await actions.save("thread", "Unsaved draft");

    expect(actions.drafts.value.get("thread")).toMatchObject({
      draft: "Unsaved draft",
      kind: "editing",
    });
    expect(addSystemMessage).toHaveBeenCalledWith(message);
    expect(renameThread).toHaveBeenCalledTimes(boundary === "connection" ? 0 : 1);
  });

  it("keeps preparing auto-name while a rename save is in flight", async () => {
    const context = deferred<ThreadTitleContext | null>();
    const saved = deferred<boolean>();
    const readyContext = { userRequest: "Name this thread.", assistantResponse: "Done." };
    const resolveThreadTitleContext = vi.fn().mockReturnValue(context.promise);
    const generateThreadTitle = vi.fn().mockResolvedValue("Generated title");
    const { actions } = actionsFixture({
      renameThread: vi.fn(() => saved.promise),
      resolveThreadTitleContext,
      generateThreadTitle,
    });

    actions.start("thread");
    await nextTurn();
    expect(resolveThreadTitleContext).toHaveBeenCalledExactlyOnceWith("thread");

    const saving = actions.save("thread", "Unsaved draft");
    await nextTurn();
    actions.updateDraft("thread", "Changed while saving");
    context.resolve(readyContext);
    await nextTurn();
    expect(actions.drafts.value.get("thread")?.kind).toBe("saving");
    saved.reject(new Error("Rename failed."));
    await saving;
    await nextTurn();
    expect(resolveThreadTitleContext).toHaveBeenCalledOnce();

    await actions.autoNameDraft("thread");
    expect(generateThreadTitle).toHaveBeenCalledWith(readyContext, expect.any(AbortSignal));
    expect(actions.drafts.value.get("thread")).toMatchObject({
      draft: "Generated title",
      kind: "editing",
    });
  });

  it("begins a fresh edit on the same thread immediately after its UI resets during a save", async () => {
    const pending = deferred<boolean>();
    const renameThread = vi.fn<ThreadRenameEditorActionsHost["renameThread"]>(() => pending.promise);
    const { actions, sessionActor, addSystemMessage } = actionsFixture({ renameThread });
    const open = resumedThreadFixture(threadFixture("thread"));
    sessionActor.send(open);
    actions.start("thread");
    const saving = actions.save("thread", "Old title");
    await nextTurn();
    const mayStart = renameThread.mock.calls[0]?.[2]?.shouldStart;
    expect(mayStart?.()).toBe(true);
    sessionActor.send(open);
    expect(mayStart?.()).toBe(false);
    expect(actions.start("thread")).toBe(true);
    actions.updateDraft("thread", "Fresh draft");
    pending.reject(new Error("Old save failed"));
    await saving;
    await nextTurn();
    expect(actions.drafts.value.get("thread")?.draft).toBe("Fresh draft");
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
      const { actions } = actionsFixture({ generateThreadTitle });

      actions.start("thread");
      await nextTurn();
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
        await nextTurn();
      }
      expect(generateThreadTitle.mock.calls[0]?.[1].aborted).toBe(true);
      expect(actions.drafts.value.get("thread")).toMatchObject({
        draft: "Thread preview",
        kind: "editing",
      });
      const second = actions.autoNameDraft("thread");
      await vi.waitFor(() => expect(generateThreadTitle).toHaveBeenCalledTimes(2));

      firstTitle.resolve("Cancelled title");
      await first;

      expect(actions.drafts.value.get("thread")).toMatchObject({
        draft: "Thread preview",
        kind: "generating",
      });
      secondTitle.resolve("Current title");
      await second;
      expect(actions.drafts.value.get("thread")).toMatchObject({
        draft: "Current title",
        kind: "editing",
      });
    },
  );
});

function actionsFixture(
  overrides: Partial<Omit<ThreadRenameEditorActionsHost, "threadById" | "sessionActor">> & { threads?: Thread[] } = {},
) {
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

function pendingTitleGeneration() {
  const generatedTitle = deferred<string>();
  let signal: AbortSignal | undefined;
  const generateThreadTitle = vi.fn<ThreadRenameEditorActionsHost["generateThreadTitle"]>((_context, generationSignal) => {
    signal = generationSignal;
    return generatedTitle.promise;
  });
  return { generatedTitle, generateThreadTitle, generationSignal: () => signal };
}
