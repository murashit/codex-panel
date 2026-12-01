import { type ReadonlySignal, signal } from "@preact/signals";
import { type ActorRefFrom, assertEvent, assign, createActor, fromPromise, setup } from "xstate";
import type { Thread } from "../../../domain/threads/model";
import { type ThreadTitleContext, threadRenameDraftTitle } from "../../../domain/threads/title";

import type { ThreadMutationPort, ThreadTitlePort } from "../workflows/ports";

export interface ThreadRenameActiveState {
  readonly kind: "editing" | "saving" | "generating";
  readonly draft: string;
  readonly canAutoName: boolean;
}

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

type EditorEvent =
  | { type: "draft"; value: string }
  | { type: "save"; value: string }
  | { type: "generate" }
  | { type: "cancelGeneration" }
  | { type: "cancel" };
function renameMachine(host: ThreadRenameEditorHost, threadId: string, draft: string) {
  const types: {
    context?: { draft: string; titleContext: ThreadTitleContext | null };
    events?: EditorEvent;
  } = {};
  return setup({
    types,
    actors: {
      prepare: fromPromise(() => host.persistedContext(threadId)),
      generate: fromPromise<string, ThreadTitleContext>(async ({ input, signal }) => {
        const title = await host.generateTitle(input, signal);
        if (!title) throw new Error("Codex did not return a usable thread title.");
        return title;
      }),
      save: fromPromise(({ input, signal }: { input: string; signal: AbortSignal }) => host.renameThread(threadId, input, signal)),
    },
    actions: {
      report: (_, params: { error: unknown }) => {
        host.reportError(params.error);
      },
    },
  }).createMachine({
    context: { draft, titleContext: null },
    initial: "editing",
    invoke: {
      src: "prepare",
      onDone: { actions: assign({ titleContext: ({ event }) => event.output }) },
      onError: {},
    },
    states: {
      editing: {
        on: {
          draft: { actions: assign({ draft: ({ event }) => event.value }) },
          save: "saving",
          generate: { target: "generating", guard: ({ context }) => context.titleContext !== null },
          cancel: "closed",
        },
      },
      generating: {
        on: { cancelGeneration: "editing", cancel: "closed" },
        invoke: {
          src: "generate",
          input: ({ context }) => {
            if (!context.titleContext) throw new Error("Missing title context.");
            return context.titleContext;
          },
          onDone: { target: "editing", actions: assign({ draft: ({ event }) => event.output }) },
          onError: { target: "editing", actions: { type: "report", params: ({ event }) => ({ error: event.error }) } },
        },
      },
      saving: {
        invoke: {
          src: "save",
          input: ({ event }) => {
            assertEvent(event, "save");
            return event.value;
          },
          onDone: "closed",
          onError: { target: "editing", actions: { type: "report", params: ({ event }) => ({ error: event.error }) } },
        },
      },
      closed: { type: "final" },
    },
  });
}

type ThreadRenameActor = ActorRefFrom<ReturnType<typeof renameMachine>>;
type RenameSnapshot = ReturnType<ThreadRenameActor["getSnapshot"]>;
function renameEditorState(state: RenameSnapshot): ThreadRenameActiveState {
  return {
    kind: state.matches("generating") ? "generating" : state.matches("saving") ? "saving" : "editing",
    draft: state.context.draft,
    canAutoName: state.context.titleContext !== null,
  };
}
export function createThreadRenameEditor(host: ThreadRenameEditorHost): ThreadRenameEditor {
  const drafts = signal<ReadonlyMap<string, ThreadRenameActiveState>>(new Map());
  const editors = new Map<string, ThreadRenameActor>();
  function publishDrafts() {
    const active = new Map<string, ThreadRenameActiveState>();
    for (const [id, actor] of editors) {
      active.set(id, renameEditorState(actor.getSnapshot()));
    }
    drafts.value = active;
  }
  function invalidate(id?: string) {
    if (id !== undefined) {
      const editor = editors.get(id);
      if (!editor) return;
      editor.stop();
      editors.delete(id);
    } else {
      for (const actor of editors.values()) actor.stop();
      editors.clear();
    }
    publishDrafts();
  }
  return {
    drafts,
    invalidate,
    cancelGenerations() {
      for (const actor of editors.values()) actor.send({ type: "cancelGeneration" });
    },
    start(threadId) {
      const existing = editors.get(threadId);
      if (
        host.exclusive
          ? [...editors.values()].some((actor) => actor.getSnapshot().matches("saving"))
          : existing?.getSnapshot().matches("saving")
      )
        return false;
      const thread = host.threadById(threadId);
      if (!thread) return false;
      if (host.exclusive) invalidate();
      else existing?.stop();
      const actor = createActor(renameMachine(host, threadId, threadRenameDraftTitle(thread)));
      editors.set(threadId, actor);
      actor.subscribe((state) => {
        if (state.status === "done") editors.delete(threadId);
        publishDrafts();
      });
      actor.start();
      return true;
    },
    updateDraft: (id, value) => editors.get(id)?.send({ type: "draft", value }),
    cancel: (id) => editors.get(id)?.send({ type: "cancel" }),
    cancelAutoName: (id) => editors.get(id)?.send({ type: "cancelGeneration" }),
    save: (id, value) => editors.get(id)?.send({ type: "save", value }),
    autoName: (id) => editors.get(id)?.send({ type: "generate" }),
  };
}
