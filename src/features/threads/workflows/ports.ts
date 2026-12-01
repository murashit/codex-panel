import type { Thread } from "../../../domain/threads/model";
import type { ThreadTitleContext } from "../../../domain/threads/title";
import type { ThreadTranscript } from "../../../domain/threads/transcript";

interface ArchiveSession {
  readTranscript(): Promise<ThreadTranscript>;
  archive(): Promise<void>;
}

export interface ThreadMutationPort {
  renameThread(threadId: string, name: string, signal?: AbortSignal): Promise<void>;
  setThreadPinned(threadId: string, isPinned: boolean): Promise<void>;
  withArchiveSession<T>(threadId: string, operation: (session: ArchiveSession) => Promise<T>): Promise<T>;
  restoreThread(threadId: string): Promise<Thread>;
  deleteThread(threadId: string): Promise<void>;
}

export interface ThreadTitlePort {
  persistedContext(threadId: string): Promise<ThreadTitleContext | null>;
  generateTitle(context: ThreadTitleContext, signal: AbortSignal): Promise<string | null>;
}
