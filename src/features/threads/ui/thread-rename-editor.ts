import { batch, type ReadonlySignal, signal } from "@preact/signals";
import type { Thread } from "../../../domain/threads/model";
import { threadRenameDraftTitle } from "../../../domain/threads/title";
import type { ThreadMutationPort, ThreadTitlePort } from "../workflows/ports";

type Draft =
  | { kind: "editing"; draft: string; controller?: never }
  | { kind: "saving" | "generating"; draft: string; controller: AbortController };

export type ThreadRenameActiveState = Readonly<Pick<Draft, "kind" | "draft">>;

export interface ThreadRenameEditorHost extends ThreadTitlePort, Pick<ThreadMutationPort, "renameThread"> {
  threadById(threadId: string): Thread | undefined;
  reportError(error: unknown): void;
  exclusive?: boolean;
}

export interface ThreadRenameEditor {
  readonly drafts: ReadonlySignal<ReadonlyMap<string, ThreadRenameActiveState>>;
  invalidate(id?: string): void;
  cancelGenerations(): void;
  start(threadId: string): boolean;
  updateDraft(threadId: string, value: string): void;
  cancel(threadId: string): void;
  cancelAutoName(threadId: string): void;
  save(threadId: string, value: string): void;
  autoName(threadId: string): void;
}

export function createThreadRenameEditor(host: ThreadRenameEditorHost): ThreadRenameEditor {
  const drafts = signal<ReadonlyMap<string, Draft>>(new Map());

  function setDraft(id: string, state?: Draft) {
    const next = new Map(drafts.peek());
    if (state) next.set(id, state);
    else next.delete(id);
    drafts.value = next;
  }

  function invalidate(id?: string) {
    const current = drafts.peek();
    if (id === undefined) {
      if (!current.size) return;
      drafts.value = new Map();
      for (const state of current.values()) state.controller?.abort();
    } else if (current.has(id)) {
      setDraft(id);
      current.get(id)?.controller?.abort();
    }
  }

  function cancelAutoName(id: string) {
    const state = drafts.peek().get(id);
    if (state?.kind !== "generating") return;
    setDraft(id, { kind: "editing", draft: state.draft });
    state.controller.abort();
  }

  async function submit(id: string, manualTitle?: string) {
    const state = drafts.peek().get(id);
    if (state?.kind !== "editing") return;
    const controller = new AbortController();
    const { signal } = controller;
    setDraft(id, { kind: manualTitle === undefined ? "generating" : "saving", draft: state.draft, controller });
    try {
      if (manualTitle !== undefined) {
        await host.renameThread(id, manualTitle, signal);
        if (!signal.aborted) setDraft(id);
        return;
      }
      const input = await host.persistedContext(id);
      signal.throwIfAborted();
      if (!input) throw new Error("A completed exchange is needed to suggest a title.");
      const title = await host.generateTitle(input, signal);
      if (!title) throw new Error("Codex did not return a usable thread title.");
      if (!signal.aborted) setDraft(id, { kind: "editing", draft: title });
    } catch (error) {
      if (signal.aborted) return;
      setDraft(id, state);
      host.reportError(error);
    }
  }

  return {
    drafts,
    invalidate,
    cancelAutoName,
    cancelGenerations() {
      for (const id of drafts.peek().keys()) cancelAutoName(id);
    },
    start(id) {
      const current = drafts.peek();
      if (host.exclusive ? [...current.values()].some((state) => state.kind === "saving") : current.get(id)?.kind === "saving")
        return false;
      const thread = host.threadById(id);
      if (!thread) return false;
      batch(() => {
        invalidate(host.exclusive ? undefined : id);
        setDraft(id, { kind: "editing", draft: threadRenameDraftTitle(thread) });
      });
      return true;
    },
    updateDraft(id, draft) {
      if (drafts.peek().get(id)?.kind === "editing") setDraft(id, { kind: "editing", draft });
    },
    cancel(id) {
      if (drafts.peek().get(id)?.kind !== "saving") invalidate(id);
    },
    save: (id, value) => void submit(id, value),
    autoName: (id) => void submit(id),
  };
}
