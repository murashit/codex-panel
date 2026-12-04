import { createThreadRenameEditor, type ThreadRenameEditorHost } from "../../../threads/ui/thread-rename-editor";
import type { ChatSessionActor } from "../../application/state/actor";

export type ThreadRenameEditorActions = ReturnType<typeof createThreadRenameEditorActions>;
export function createThreadRenameEditorActions(sessionActor: ChatSessionActor, host: ThreadRenameEditorHost) {
  const editor = createThreadRenameEditor({ ...host, exclusive: true });
  const reset = sessionActor
    .select((state) => state.context.ui.lifetime)
    .subscribe(() => {
      editor.invalidate();
    });
  const connectionReset = sessionActor.on("connection.cleared", () => {
    editor.cancelGenerations();
  });
  return {
    ...editor,
    dispose() {
      reset.unsubscribe();
      connectionReset.unsubscribe();
      editor.invalidate();
    },
  };
}
