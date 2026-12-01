import { errorMessage } from "../../../domain/text/error-message";
import { normalizeExplicitThreadName } from "../../../domain/threads/model";
import type { ThreadTranscript } from "../../../domain/threads/transcript";
import { createKeyedOperationCoordinator } from "../../../shared/async/keyed-operation-coordinator";
import { type ArchiveExportDestination, type ArchiveExportSettings, exportArchivedThreadMarkdown } from "./archive-export";
import type { ThreadMutationPort } from "./ports";

export type ArchiveThreadResult =
  | { readonly kind: "archived"; readonly exportedPath: string | null }
  | { readonly kind: "blocked"; readonly reason: "thread-busy"; readonly exportedPath: string | null }
  | { readonly kind: "failed"; readonly message: string; readonly exportedPath: string | null };

export interface ThreadMutationCommandsHost {
  port: ThreadMutationPort;
  archiveExport: {
    settings(): ArchiveExportSettings & { readonly archiveExportEnabled: boolean };
    vaultPath: string;
    vaultConfigDir: string;
  };
  archiveDestination(): ArchiveExportDestination;
  threadIsBusy(threadId: string): boolean;
  archiveActivityChanged: () => void;
}

interface ArchiveThreadOptions {
  saveMarkdown?: boolean;
  afterArchive?: () => void;
}

interface RenameThreadOptions {
  shouldStart?: () => boolean;
}

export interface ThreadMutationCommands extends Pick<ThreadMutationPort, "setThreadPinned" | "restoreThread" | "deleteThread"> {
  renameThread: (threadId: string, value: string, options?: RenameThreadOptions) => Promise<boolean>;
  archiveThread(threadId: string, options?: ArchiveThreadOptions): Promise<ArchiveThreadResult>;
}

export function createThreadMutationCommands(
  host: ThreadMutationCommandsHost,
): ThreadMutationCommands & { readonly archivingThreadIds: ReadonlySet<string> } {
  const nameMutations = createKeyedOperationCoordinator<string>();
  const archivingThreadIds = new Set<string>();
  return {
    setThreadPinned: (threadId, isPinned) => host.port.setThreadPinned(threadId, isPinned),
    restoreThread: (threadId) => host.port.restoreThread(threadId),
    deleteThread: (threadId) => host.port.deleteThread(threadId),
    archivingThreadIds,
    async renameThread(threadId, value, options = {}) {
      const name = normalizeExplicitThreadName(value);
      if (!name) return false;
      return nameMutations.run(threadId, async () => {
        if (options.shouldStart && !options.shouldStart()) return false;
        await host.port.renameThread(threadId, name);
        return true;
      });
    },
    async archiveThread(threadId, options = {}) {
      if (archivingThreadIds.has(threadId)) throw new Error("An operation is already in progress.");
      const canArchive = () => !host.threadIsBusy(threadId);
      if (!canArchive()) return { kind: "blocked", reason: "thread-busy", exportedPath: null };
      archivingThreadIds.add(threadId);
      queueMicrotask(host.archiveActivityChanged);
      try {
        const saveMarkdown = options.saveMarkdown ?? host.archiveExport.settings().archiveExportEnabled;
        const result = await host.port.withArchiveSession<ArchiveThreadResult>(threadId, async (session) => {
          let exportedPath: string | null = null;
          if (saveMarkdown) {
            if (!canArchive()) return { kind: "blocked", reason: "thread-busy", exportedPath };
            exportedPath = await saveArchiveMarkdown(host, await session.readTranscript());
          }
          if (!canArchive()) return { kind: "blocked", reason: "thread-busy", exportedPath };
          try {
            await session.archive();
          } catch (error) {
            return { kind: "failed", message: errorMessage(error), exportedPath };
          }
          return { kind: "archived", exportedPath };
        });
        if (result.kind === "archived") options.afterArchive?.();
        return result;
      } finally {
        archivingThreadIds.delete(threadId);
        queueMicrotask(host.archiveActivityChanged);
      }
    },
  };
}

async function saveArchiveMarkdown(host: ThreadMutationCommandsHost, thread: ThreadTranscript): Promise<string> {
  const { path } = await exportArchivedThreadMarkdown(
    thread,
    { ...host.archiveExport.settings(), vaultPath: host.archiveExport.vaultPath, vaultConfigDir: host.archiveExport.vaultConfigDir },
    host.archiveDestination(),
  );
  return path;
}
