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
  return {
    ...editor,
    dispose() {
      reset.unsubscribe();
      editor.invalidate();
    },
  };
}
