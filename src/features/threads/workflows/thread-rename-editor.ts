import { type ActorRefFrom, assign, createActor, fromPromise, setup, toPromise } from "xstate";
import type { ThreadRenameActiveState, ThreadTitleContext } from "../../../domain/threads/title";

export interface ThreadRenameEditorHost {
  initialDraft(threadId: string): string | null;
  prepare?(): Promise<void>;
  renameThread(threadId: string, value: string, shouldStart: () => boolean): Promise<unknown>;
  resolveTitleContext(threadId: string): Promise<ThreadTitleContext | null>;
  generateTitle(context: ThreadTitleContext, signal: AbortSignal): Promise<string | null>;
  reportError(error: unknown): void;
  exclusive?: boolean;
}

export interface ThreadRenameEditor {
  readonly exclusiveSnapshot: () => RenameSnapshot | undefined;
  readonly subscribe: (listener: () => void) => () => void;
  invalidate(id?: string): void;
  readonly read: (id: string) => ThreadRenameActiveState | undefined;
  cancelGenerations(): void;
  start(threadId: string): boolean;
  updateDraft(threadId: string, value: string): void;
  cancel(threadId: string): void;
  cancelAutoName(threadId: string): void;
  save(threadId: string, value: string): Promise<void>;
  autoNameDraft(threadId: string): Promise<void>;
}

type EditorEvent =
  | { type: "draft"; value: string }
  | { type: "save"; value: string }
  | { type: "generate" }
  | { type: "cancelGeneration" }
  | { type: "cancel" };
function renameMachine(host: ThreadRenameEditorHost, threadId: string, draft: string) {
  const types: {
    context?: { threadId: string; draft: string; autoName: ThreadRenameActiveState["autoName"]; saveValue: string };
    events?: EditorEvent;
  } = {};
  return setup({
    types,
    actors: {
      prepare: fromPromise<ThreadTitleContext | null>(async ({ signal }) => {
        await host.prepare?.();
        signal.throwIfAborted();
        return host.resolveTitleContext(threadId);
      }),
      generate: fromPromise<string, ThreadTitleContext>(async ({ input, signal }) => {
        const title = await host.generateTitle(input, signal);
        if (!title) throw new Error("Codex did not return a usable thread title.");
        return title;
      }),
      save: fromPromise<undefined, string>(async ({ input, signal }) => {
        await host.prepare?.();
        const isCurrent = () => !signal.aborted;
        if (isCurrent()) await host.renameThread(threadId, input, isCurrent);
      }),
    },
    actions: {
      report: (_, params: { error: unknown }) => {
        host.reportError(params.error);
      },
    },
  }).createMachine({
    context: { threadId, draft, autoName: { kind: "checking" }, saveValue: "" },
    initial: "editing",
    invoke: {
      src: "prepare",
      onDone: {
        actions: assign({ autoName: ({ event }) => (event.output ? { kind: "ready", context: event.output } : { kind: "unavailable" }) }),
      },
      onError: { actions: assign({ autoName: { kind: "unavailable" } }) },
    },
    states: {
      editing: {
        on: {
          draft: { actions: assign({ draft: ({ event }) => event.value }) },
          save: { target: "saving", actions: assign({ saveValue: ({ event }) => event.value }) },
          generate: { target: "generating", guard: ({ context }) => context.autoName.kind === "ready" },
          cancel: "closed",
        },
      },
      generating: {
        on: { cancelGeneration: "editing", cancel: "closed" },
        invoke: {
          id: "generating",
          src: "generate",
          input: ({ context }) => {
            if (context.autoName.kind !== "ready") throw new Error("Missing title context.");
            return context.autoName.context;
          },
          onDone: { target: "editing", actions: assign({ draft: ({ event }) => event.output }) },
          onError: { target: "editing", actions: { type: "report", params: ({ event }) => ({ error: event.error }) } },
        },
      },
      saving: {
        invoke: {
          id: "saving",
          src: "save",
          input: ({ context }) => context.saveValue,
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
export function renameEditorState(state: RenameSnapshot | undefined): ThreadRenameActiveState | undefined {
  if (state?.status !== "active") return undefined;
  const { draft, autoName } = state.context;
  if (state.matches("generating") && autoName.kind === "ready") return { kind: "generating", draft, autoName };
  return { kind: state.matches("saving") ? "saving" : "editing", draft, autoName };
}
export function createThreadRenameEditor(host: ThreadRenameEditorHost): ThreadRenameEditor {
  const editors = new Map<string, ThreadRenameActor>();
  const listeners = new Set<() => void>();
  function notify() {
    for (const listener of listeners) listener();
  }
  function invalidate(id?: string) {
    if (id !== undefined) {
      editors.get(id)?.stop();
      editors.delete(id);
    } else {
      for (const actor of editors.values()) actor.stop();
      editors.clear();
    }
    notify();
  }
  async function perform(threadId: string, event: EditorEvent, phase: "saving" | "generating"): Promise<void> {
    const actor = editors.get(threadId);
    if (!actor?.getSnapshot().can(event)) return;
    actor.send(event);
    const child = actor.getSnapshot().children[phase];
    if (child) await toPromise(child).catch(() => undefined);
  }
  return {
    invalidate,
    read: (id) => renameEditorState(editors.get(id)?.getSnapshot()),
    exclusiveSnapshot: () => editors.values().next().value?.getSnapshot(),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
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
      const draft = host.initialDraft(threadId);
      if (draft === null) return false;
      if (host.exclusive) invalidate();
      else existing?.stop();
      const actor = createActor(renameMachine(host, threadId, draft));
      editors.set(threadId, actor);
      actor.subscribe((state) => {
        if (state.status === "done") editors.delete(threadId);
        notify();
      });
      actor.start();
      return true;
    },
    updateDraft: (id, value) => editors.get(id)?.send({ type: "draft", value }),
    cancel: (id) => editors.get(id)?.send({ type: "cancel" }),
    cancelAutoName: (id) => editors.get(id)?.send({ type: "cancelGeneration" }),
    save: (id, value) => perform(id, { type: "save", value }, "saving"),
    autoNameDraft: (id) => perform(id, { type: "generate" }, "generating"),
  };
}
