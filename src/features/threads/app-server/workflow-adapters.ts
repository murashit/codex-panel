import type { AppServerClientAccess } from "../../../app-server/connection/client-access";
import type { EphemeralStructuredTurnRunner } from "../../../app-server/services/ephemeral-structured-turn";
import type { AppServerRequestClient } from "../../../app-server/services/request-client";
import {
  archiveThread,
  deleteThread,
  readCompletedTurnTranscriptSummariesPage,
  readThreadForArchiveExport,
  renameThread,
  restoreArchivedThread,
  setThreadPinned,
} from "../../../app-server/services/threads";
import { type ThreadTitleContext, threadTitleContextFromTurnTranscriptSummary } from "../../../domain/threads/title";
import type { ThreadMutationPort, ThreadTitlePort } from "../workflows/ports";
import { generateThreadTitleWithCodex, type ThreadTitleRuntimeSettings } from "./thread-title-generation";

export function createThreadMutationAdapter(clientAccess: AppServerClientAccess): ThreadMutationPort {
  return {
    async renameThread(threadId, name, signal) {
      if (signal?.aborted) return;
      await clientAccess.withClient(async (client) => {
        if (!signal?.aborted) await renameThread(client, threadId, name);
      });
    },
    setThreadPinned: (threadId, isPinned) => clientAccess.withClient((client) => setThreadPinned(client, threadId, isPinned)),
    withArchiveSession: (threadId, operation) =>
      clientAccess.withClient((client) =>
        operation({
          readTranscript: () => readThreadForArchiveExport(client, threadId),
          archive: () => archiveThread(client, threadId),
        }),
      ),
    restoreThread: (threadId) => clientAccess.withClient((client) => restoreArchivedThread(client, threadId)),
    deleteThread: (threadId) => clientAccess.withClient((client) => deleteThread(client, threadId)),
  };
}

export function createThreadTitleAdapter(options: {
  clientAccess: AppServerClientAccess;
  settings: () => ThreadTitleRuntimeSettings;
  runner: EphemeralStructuredTurnRunner;
}): ThreadTitlePort {
  return {
    persistedContext: (threadId) => options.clientAccess.withClient((client) => readPersistedTitleContext(client, threadId)),
    generateTitle: (context, signal) => generateThreadTitleWithCodex(options.runner, context, options.settings(), signal),
  };
}

const DEFAULT_CONTEXT_PAGE_LIMIT = 20;
const DEFAULT_CONTEXT_MAX_PAGES = 5;

export async function readPersistedTitleContext(client: AppServerRequestClient, threadId: string): Promise<ThreadTitleContext | null> {
  let cursor: string | null = null;

  for (let page = 0; page < DEFAULT_CONTEXT_MAX_PAGES; page += 1) {
    const response = await readCompletedTurnTranscriptSummariesPage(client, threadId, cursor, DEFAULT_CONTEXT_PAGE_LIMIT);
    for (const summary of response.summaries) {
      const context = threadTitleContextFromTurnTranscriptSummary(summary);
      if (context) return context;
    }
    if (!response.nextCursor) break;
    cursor = response.nextCursor;
  }

  return null;
}
