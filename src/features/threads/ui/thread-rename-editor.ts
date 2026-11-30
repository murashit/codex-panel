import { type ReadonlySignal, signal } from "@preact/signals";
import type { ThreadRenameActiveState } from "../../../domain/threads/title";
import { createThreadRenameWorkflow, type ThreadRenameEditorHost } from "../workflows/thread-rename-editor";

export type ThreadRenameEditor = ReturnType<typeof createThreadRenameWorkflow> & {
  readonly drafts: ReadonlySignal<ReadonlyMap<string, ThreadRenameActiveState>>;
};

export function createThreadRenameEditor(host: ThreadRenameEditorHost): ThreadRenameEditor {
  const drafts = signal<ReadonlyMap<string, ThreadRenameActiveState>>(new Map());
  const commands = createThreadRenameWorkflow(host, (snapshot) => {
    drafts.value = snapshot;
  });
  return { ...commands, drafts };
}
