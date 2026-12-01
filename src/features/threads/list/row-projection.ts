import type { Thread } from "../../../domain/threads/model";
import { threadDisplayTitle } from "../../../domain/threads/title";

import type { ThreadRenameActiveState } from "../ui/thread-rename-editor";

interface ThreadRowCoreArchiveConfirmProjection {
  readonly active: boolean;
  readonly defaultSaveMarkdown: boolean;
}

export interface ThreadRowCoreProjection {
  readonly threadId: string;
  readonly title: string;
  readonly selected: boolean;
  readonly isPinned: boolean;
  readonly archiveDisabled: boolean;
  readonly rename: ThreadRenameActiveState | null;
  readonly archiveConfirm: ThreadRowCoreArchiveConfirmProjection;
}

export function threadRowCoreProjection(input: {
  readonly thread: Thread;
  readonly archiveBlockedThreadIds: ReadonlySet<string>;
  readonly selected: boolean;
  readonly renameState: ThreadRenameActiveState | undefined;
  readonly archiveConfirmActive: boolean;
  readonly defaultArchiveSaveMarkdown: boolean;
}): ThreadRowCoreProjection {
  return {
    threadId: input.thread.id,
    archiveDisabled: input.archiveBlockedThreadIds.has(input.thread.id),
    title: threadDisplayTitle(input.thread),
    selected: input.selected,
    isPinned: input.thread.isPinned === true,
    rename: input.renameState ?? null,
    archiveConfirm: {
      active: input.archiveConfirmActive,
      defaultSaveMarkdown: input.defaultArchiveSaveMarkdown,
    },
  };
}
