import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { createThreadRenameEditor, type ThreadRenameEditorHost } from "../../../../src/features/threads/ui/thread-rename-editor";
import { deferred } from "../../../support/async";
import { panelThreadFixture } from "../../../support/panel-thread";

describe("thread rename editor", () => {
  it("cancels only generation work while preserving drafts, context preparation, and saves", async () => {
    const context = { userRequest: "Request", assistantResponse: "Answer" };
    const preparing = deferred<typeof context>();
    const generated = deferred<string>();
    const saved = deferred<void>();
    const generateTitle = vi
      .fn<ThreadRenameEditorHost["generateTitle"]>()
      .mockReturnValueOnce(generated.promise)
      .mockResolvedValueOnce("Fresh title");
    const reportError = vi.fn();
    const { editor } = fixture({
      persistedContext: (threadId) => (threadId === "preparing" ? preparing.promise : Promise.resolve(context)),
      generateTitle,
      renameThread: () => saved.promise,
      reportError,
    });
    editor.start("generating");
    editor.start("saving");
    editor.start("preparing");
    await nextTurn();
    editor.updateDraft("generating", "Keep my draft");
    editor.autoName("generating");
    editor.save("saving", "Saved title");
    editor.cancelGenerations();

    expect(generateTitle.mock.calls[0]?.[1].aborted).toBe(true);
    expect(editor.drafts.value.get("generating")).toMatchObject({
      kind: "editing",
      draft: "Keep my draft",
      canAutoName: true,
    });
    expect(editor.drafts.value.get("saving")?.kind).toBe("saving");
    expect(editor.drafts.value.get("preparing")?.canAutoName).toBe(false);
    generated.reject(new Error("Cancelled generation"));
    preparing.resolve(context);
    saved.resolve();
    await nextTurn();
    expect(reportError).not.toHaveBeenCalled();
    expect(editor.drafts.value.get("saving")).toBeUndefined();
    expect(editor.drafts.value.get("preparing")?.canAutoName).toBe(true);
    editor.autoName("generating");
    await nextTurn();
    expect(generateTitle.mock.calls[1]?.[1].aborted).toBe(false);
    expect(editor.drafts.value.get("generating")?.draft).toBe("Fresh title");
  });

  it("retires an archived row's generation while another row stays editable", async () => {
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
    expect(generateTitle.mock.calls[0]?.[1].aborted).toBe(true);
    generated.resolve("Late title");
    await nextTurn();
    expect(editor.drafts.value.get("archived")).toBeUndefined();
    expect(editor.drafts.value.get("other")?.kind).toBe("editing");
  });

  it("keeps an exclusive edit until the next thread can replace it", async () => {
    const pending = deferred<string>();
    const generateTitle = vi.fn<ThreadRenameEditorHost["generateTitle"]>(() => pending.promise);
    const { editor } = fixture({
      exclusive: true,
      threadById: (id) => (id === "missing" ? undefined : panelThreadFixture({ id, preview: `${id} preview` })),
      persistedContext: async () => ({ userRequest: "Request", assistantResponse: "Answer" }),
      generateTitle,
    });
    editor.start("first");
    await nextTurn();
    editor.autoName("first");
    expect(editor.start("missing")).toBe(false);
    expect(editor.drafts.value.get("first")?.kind).toBe("generating");
    expect(editor.start("second")).toBe(true);
    expect(generateTitle.mock.calls[0]?.[1].aborted).toBe(true);
    pending.resolve("First title");
    await nextTurn();
    expect([...editor.drafts.value.keys()]).toEqual(["second"]);
    expect(editor.drafts.value.get("second")?.draft).toBe("second preview");
  });

  it("does not restore an editor whose externally owned state disappears during preparation", async () => {
    const context = deferred<{ userRequest: string; assistantResponse: string }>();
    const persistedContext = vi.fn(() => context.promise);
    const { editor } = fixture({ persistedContext });

    editor.start("thread");
    await nextTurn();
    expect(persistedContext).toHaveBeenCalledExactlyOnceWith("thread");
    editor.invalidate("thread");
    context.resolve({ userRequest: "Request", assistantResponse: "Response" });
    await nextTurn();

    expect(editor.drafts.value.get("thread")).toBeUndefined();
  });

  it("keeps independent thread-list editors concurrent", async () => {
    const readyContext = { userRequest: "First request", assistantResponse: "First response" };
    const firstContext = deferred<typeof readyContext>();
    const secondContext = deferred<null>();
    const generateTitle = vi.fn();
    const reportError = vi.fn();
    const { editor } = fixture({
      generateTitle,
      reportError,
      persistedContext: vi.fn((threadId) => (threadId === "first" ? firstContext.promise : secondContext.promise)),
    });

    editor.start("first");
    editor.start("second");

    expect(editor.drafts.value.get("first")?.kind).toBe("editing");
    expect(editor.drafts.value.get("second")?.kind).toBe("editing");
    expect(editor.drafts.value.get("second")?.canAutoName).toBe(false);
    editor.autoName("second");
    await nextTurn();
    expect(generateTitle).not.toHaveBeenCalled();
    firstContext.resolve(readyContext);
    secondContext.resolve(null);
    await nextTurn();

    expect(editor.drafts.value.get("first")).toMatchObject({ kind: "editing", canAutoName: true });
    expect(editor.drafts.value.get("second")).toMatchObject({ kind: "editing", canAutoName: false });
    editor.autoName("second");
    await nextTurn();
    expect(generateTitle).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("keeps the current draft and title generation until the result arrives", async () => {
    const generated = deferred<string>();
    const generateTitle = vi.fn(() => generated.promise);
    const { editor } = fixture({
      persistedContext: vi.fn().mockResolvedValue({ userRequest: "Request", assistantResponse: "Response" }),
      generateTitle,
    });

    editor.start("thread");
    await nextTurn();
    editor.autoName("thread");
    await nextTurn();
    editor.autoName("thread");
    await nextTurn();
    editor.updateDraft("thread", "Manual draft");

    expect(generateTitle).toHaveBeenCalledOnce();
    expect(editor.drafts.value.get("thread")).toMatchObject({ kind: "generating", draft: "thread draft" });
    generated.resolve("Title");
    await nextTurn();
    expect(editor.drafts.value.get("thread")).toMatchObject({ kind: "editing", draft: "Title" });
  });

  it("ignores a generated title after the same list editor restarts", async () => {
    const generated = deferred<string>();
    const { editor } = fixture({
      persistedContext: vi.fn().mockResolvedValue({ userRequest: "Request", assistantResponse: "Response" }),
      generateTitle: vi.fn(() => generated.promise),
    });

    editor.start("thread");
    await nextTurn();
    editor.autoName("thread");
    await nextTurn();
    editor.start("thread");
    generated.resolve("Stale title");
    await nextTurn();

    expect(editor.drafts.value.get("thread")?.draft).toBe("thread draft");
  });

  it("reports an unusable generated title and keeps the editable draft", async () => {
    const context = { userRequest: "Request", assistantResponse: "Response" };
    const reportError = vi.fn();
    const { editor } = fixture({
      persistedContext: async () => context,
      generateTitle: async () => null,
      reportError,
    });

    editor.start("thread");
    await nextTurn();
    editor.updateDraft("thread", "My title");
    editor.autoName("thread");
    await nextTurn();

    expect(reportError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "Codex did not return a usable thread title." }),
    );
    expect(editor.drafts.value.get("thread")).toEqual({ kind: "editing", draft: "My title", canAutoName: true });
  });

  it.each(["success", "failure"])("preserves a newer save when an invalidated save settles with %s", async (outcome) => {
    const old = deferred<void>();
    const current = deferred<void>();
    const renameThread = vi
      .fn<ThreadRenameEditorHost["renameThread"]>()
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise);
    const reportError = vi.fn();
    const { editor } = fixture({ renameThread, reportError });

    editor.start("thread");
    editor.save("thread", "First");
    await nextTurn();
    editor.invalidate();
    editor.start("thread");
    editor.save("thread", "Second");
    await nextTurn();

    if (outcome === "success") old.resolve();
    else old.reject(new Error("Old save failed"));
    await nextTurn();
    expect(editor.drafts.value.get("thread")?.kind).toBe("saving");
    expect(renameThread.mock.calls[1]?.[2]?.aborted).toBe(false);
    expect(reportError).not.toHaveBeenCalled();
    current.resolve();
    await nextTurn();
    expect(editor.drafts.value.get("thread")).toBeUndefined();
  });
});

function fixture(overrides: Partial<ThreadRenameEditorHost> = {}) {
  const editor = createThreadRenameEditor({
    threadById: (id) => panelThreadFixture({ id, preview: `${id} draft` }),
    renameThread: vi.fn().mockResolvedValue(undefined),
    persistedContext: vi.fn().mockResolvedValue(null),
    generateTitle: vi.fn().mockResolvedValue("Generated"),
    reportError: vi.fn(),
    ...overrides,
  });
  return { editor };
}
