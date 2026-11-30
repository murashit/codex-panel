import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import type { ThreadRenameActiveState } from "../../../../src/domain/threads/title";
import { createThreadRenameWorkflow, type ThreadRenameEditorHost } from "../../../../src/features/threads/workflows/thread-rename-editor";
import { deferred } from "../../../support/async";

describe("thread rename editor", () => {
  it("cancels only generation work while preserving drafts, context preparation, and saves", async () => {
    const context = { userRequest: "Request", assistantResponse: "Answer" };
    const preparing = deferred<typeof context>();
    const generated = deferred<string>();
    const saved = deferred<boolean>();
    const generateTitle = vi
      .fn<ThreadRenameEditorHost["generateTitle"]>()
      .mockReturnValueOnce(generated.promise)
      .mockResolvedValueOnce("Fresh title");
    const reportError = vi.fn();
    const { editor } = fixture({
      resolveTitleContext: (threadId) => (threadId === "preparing" ? preparing.promise : Promise.resolve(context)),
      generateTitle,
      renameThread: () => saved.promise,
      reportError,
    });
    editor.start("generating");
    editor.start("saving");
    editor.start("preparing");
    await nextTurn();
    editor.updateDraft("generating", "Keep my draft");
    const generation = editor.autoNameDraft("generating");
    const save = editor.save("saving", "Saved title");
    editor.cancelGenerations();

    expect(generateTitle.mock.calls[0]?.[1].aborted).toBe(true);
    expect(editor.drafts.get("generating")).toMatchObject({
      kind: "editing",
      draft: "Keep my draft",
      autoName: { kind: "ready", context },
    });
    expect(editor.drafts.get("saving")?.kind).toBe("saving");
    expect(editor.drafts.get("preparing")?.autoName.kind).toBe("checking");
    generated.reject(new Error("Cancelled generation"));
    preparing.resolve(context);
    saved.resolve(true);
    await Promise.all([generation, save]);
    await nextTurn();
    expect(reportError).not.toHaveBeenCalled();
    expect(editor.drafts.get("saving")).toBeUndefined();
    expect(editor.drafts.get("preparing")?.autoName.kind).toBe("ready");
    await editor.autoNameDraft("generating");
    expect(generateTitle.mock.calls[1]?.[1].aborted).toBe(false);
    expect(editor.drafts.get("generating")?.draft).toBe("Fresh title");
  });

  it("retires an archived row's generation while another row stays editable", async () => {
    const generated = deferred<string>();
    const generateTitle = vi.fn<ThreadRenameEditorHost["generateTitle"]>(() => generated.promise);
    const { editor } = fixture({
      generateTitle,
      resolveTitleContext: async () => ({ userRequest: "Request", assistantResponse: "Answer" }),
    });
    editor.start("archived");
    editor.start("other");
    await nextTurn();
    const generation = editor.autoNameDraft("archived");
    editor.invalidate("archived");
    expect(generateTitle.mock.calls[0]?.[1].aborted).toBe(true);
    generated.resolve("Late title");
    await generation;
    expect(editor.drafts.get("archived")).toBeUndefined();
    expect(editor.drafts.get("other")?.kind).toBe("editing");
  });

  it("keeps an exclusive edit when a new target is unavailable", () => {
    const { editor } = fixture({ exclusive: true, initialDraft: (id) => (id === "missing" ? null : "Draft") });
    expect(editor.start("first")).toBe(true);
    expect(editor.start("missing")).toBe(false);
    expect(editor.drafts.get("first")?.kind).toBe("editing");
  });

  it("does not restore an editor whose externally owned state disappears during preparation", async () => {
    const context = deferred<{ userRequest: string; assistantResponse: string }>();
    const resolveTitleContext = vi.fn(() => context.promise);
    const { editor } = fixture({ resolveTitleContext });

    editor.start("thread");
    await nextTurn();
    expect(resolveTitleContext).toHaveBeenCalledExactlyOnceWith("thread");
    editor.invalidate("thread");
    context.resolve({ userRequest: "Request", assistantResponse: "Response" });
    await nextTurn();

    expect(editor.drafts.get("thread")).toBeUndefined();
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
      resolveTitleContext: vi.fn((threadId) => (threadId === "first" ? firstContext.promise : secondContext.promise)),
    });

    editor.start("first");
    editor.start("second");

    expect(editor.drafts.get("first")?.kind).toBe("editing");
    expect(editor.drafts.get("second")?.kind).toBe("editing");
    expect(editor.drafts.get("second")?.autoName.kind).toBe("checking");
    await editor.autoNameDraft("second");
    expect(generateTitle).not.toHaveBeenCalled();
    firstContext.resolve(readyContext);
    secondContext.resolve(null);
    await nextTurn();

    expect(editor.drafts.get("first")).toMatchObject({ kind: "editing", autoName: { kind: "ready", context: readyContext } });
    expect(editor.drafts.get("second")).toMatchObject({ kind: "editing", autoName: { kind: "unavailable" } });
    await editor.autoNameDraft("second");
    expect(generateTitle).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("keeps the current draft and title generation until the result arrives", async () => {
    const generated = deferred<string>();
    const generateTitle = vi.fn(() => generated.promise);
    const { editor } = fixture({
      resolveTitleContext: vi.fn().mockResolvedValue({ userRequest: "Request", assistantResponse: "Response" }),
      generateTitle,
    });

    editor.start("thread");
    await nextTurn();
    const generation = editor.autoNameDraft("thread");
    await nextTurn();
    await editor.autoNameDraft("thread");
    editor.updateDraft("thread", "Manual draft");

    expect(generateTitle).toHaveBeenCalledOnce();
    expect(editor.drafts.get("thread")).toMatchObject({ kind: "generating", draft: "thread draft" });
    generated.resolve("Title");
    await generation;
    expect(editor.drafts.get("thread")).toMatchObject({ kind: "editing", draft: "Title" });
  });

  it("ignores a generated title after the same list editor restarts", async () => {
    const generated = deferred<string>();
    const { editor } = fixture({
      resolveTitleContext: vi.fn().mockResolvedValue({ userRequest: "Request", assistantResponse: "Response" }),
      generateTitle: vi.fn(() => generated.promise),
    });

    editor.start("thread");
    await nextTurn();
    const generation = editor.autoNameDraft("thread");
    await nextTurn();
    editor.start("thread");
    generated.resolve("Stale title");
    await generation;

    expect(editor.drafts.get("thread")?.draft).toBe("thread draft");
  });

  it("reports an unusable generated title and keeps the editable draft", async () => {
    const context = { userRequest: "Request", assistantResponse: "Response" };
    const reportError = vi.fn();
    const { editor } = fixture({
      resolveTitleContext: async () => context,
      generateTitle: async () => null,
      reportError,
    });

    editor.start("thread");
    await nextTurn();
    editor.updateDraft("thread", "My title");
    await editor.autoNameDraft("thread");

    expect(reportError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "Codex did not return a usable thread title." }),
    );
    expect(editor.drafts.get("thread")).toEqual({ kind: "editing", draft: "My title", autoName: { kind: "ready", context } });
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
    const first = editor.save("thread", "First");
    await nextTurn();
    editor.invalidate();
    editor.start("thread");
    const second = editor.save("thread", "Second");
    await nextTurn();

    if (outcome === "success") old.resolve();
    else old.reject(new Error("Old save failed"));
    await first;
    expect(renameThread.mock.calls[1]?.[2]()).toBe(true);
    expect(reportError).not.toHaveBeenCalled();
    current.resolve();
    await second;
    expect(editor.drafts.get("thread")).toBeUndefined();
  });
});

function fixture(overrides: Partial<ThreadRenameEditorHost> = {}) {
  const host: ThreadRenameEditorHost = {
    initialDraft: (threadId) => `${threadId} draft`,
    renameThread: vi.fn().mockResolvedValue(true),
    resolveTitleContext: vi.fn().mockResolvedValue(null),
    generateTitle: vi.fn().mockResolvedValue("Generated"),
    reportError: vi.fn(),
    ...overrides,
  };
  let drafts: ReadonlyMap<string, ThreadRenameActiveState> = new Map();
  const commands = createThreadRenameWorkflow(host, (snapshot) => {
    drafts = snapshot;
  });
  return {
    editor: {
      ...commands,
      get drafts() {
        return drafts;
      },
    },
  };
}
