import { errorMessage } from "../../../../domain/text/error-message";
import type { Thread } from "../../../../domain/threads/model";
import type { ThreadRenameActiveState, ThreadTitleContext } from "../../../../domain/threads/title";
import { threadRenameDraftTitle } from "../../../../domain/threads/title";
import type { ThreadMutationCommands } from "../../../threads/workflows/thread-mutation-commands";
import { createThreadRenameEditor, renameEditorState, type ThreadRenameEditor } from "../../../threads/workflows/thread-rename-editor";
import type { ChatSessionActor } from "../../application/state/actor";
import { activeThreadId, type ChatSessionSnapshot } from "../../application/state/model";
import { threadStreamItems } from "../../application/state/thread-stream";
import { firstThreadTitleContextFromThreadStreamItems } from "../../application/threads/title-context";

export interface ThreadRenameEditorActionsHost {
  sessionActor: ChatSessionActor;
  ensureConnected: () => Promise<void>;
  addSystemMessage: (text: string) => void;
  renameThread: ThreadMutationCommands["renameThread"];
  resolveThreadTitleContext(threadId: string): Promise<ThreadTitleContext | null>;
  generateThreadTitle(context: ThreadTitleContext, signal: AbortSignal): Promise<string | null>;
  threadById(threadId: string): Thread | undefined;
}

export interface ThreadRenameEditorActions extends ThreadRenameEditor {
  dispose(): void;
}

export function createThreadRenameEditorActions(host: ThreadRenameEditorActionsHost): ThreadRenameEditorActions {
  const editor = createThreadRenameEditor({
    exclusive: true,
    initialDraft: (threadId) => {
      const thread = host.threadById(threadId);
      if (!thread) return null;
      return threadRenameDraftTitle(thread);
    },
    prepare: () => host.ensureConnected(),
    renameThread: (threadId, value, shouldStart) => host.renameThread(threadId, value, { shouldStart }),
    resolveTitleContext: (threadId) => host.resolveThreadTitleContext(threadId),
    generateTitle: (context, signal) => host.generateThreadTitle(context, signal),
    reportError: (error) => {
      host.addSystemMessage(errorMessage(error));
    },
  });

  const reset = host.sessionActor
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

export type ChatRenameState = { kind: "idle" } | (ThreadRenameActiveState & { threadId: string });
export function chatRenameState(snapshot: ReturnType<ThreadRenameEditor["exclusiveSnapshot"]>): ChatRenameState {
  const state = renameEditorState(snapshot);
  return state && snapshot ? { ...state, threadId: snapshot.context.threadId } : { kind: "idle" };
}

export function activeThreadRenameTitleContext(state: ChatSessionSnapshot, threadId: string): ThreadTitleContext | null {
  return activeThreadId(state) === threadId
    ? firstThreadTitleContextFromThreadStreamItems(threadStreamItems(state.context.threadStream))
    : null;
}
