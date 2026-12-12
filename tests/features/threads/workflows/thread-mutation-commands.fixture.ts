import { vi } from "vitest";
import type { AppServerClient, AppServerClientAccess } from "../../../../src/app-server/connection/client";
import { createThreadMutationAdapter } from "../../../../src/features/threads/app-server/workflow-adapters";
import {
  createThreadMutationCommands,
  type ThreadMutationCommandsHost,
} from "../../../../src/features/threads/workflows/thread-mutation-commands";
import { DEFAULT_SETTINGS } from "../../../../src/settings/preferences";
import type { VaultMarkdownDestination } from "../../../../src/shared/vault/write-operations";
import { threadListRecord } from "../../../support/thread-catalog";

export const threadId = "abcdef12-9999";

export function operationsFixture(
  options: {
    archiveFolder?: string;
    archiveExportEnabled?: boolean;
    clientAccess?: AppServerClientAccess;
    client?: MockClient;
    threadIsBusy?: (threadId: string) => boolean;
    archiveActivityChanged?: () => void;
  } = {},
) {
  const client = options.client ?? clientMock();
  const archiveDestination = archiveDestinationMock();
  const host: ThreadMutationCommandsHost = {
    port: createThreadMutationAdapter(
      options.clientAccess ?? {
        withClient: async (operation) => {
          return operation(client as unknown as AppServerClient);
        },
      },
    ),
    archiveExport: {
      settings: () => ({
        archiveExportEnabled: options.archiveExportEnabled ?? false,
        archiveExportFolderTemplate: options.archiveFolder ?? "Archive",
        archiveExportFilenameTemplate: "{{title}} {{shortId}}",
        archiveExportTags: DEFAULT_SETTINGS.archiveExportTags,
      }),
      vaultPath: "/vault",
      vaultConfigDir: "vault-config",
    },
    archiveDestination: () => archiveDestination,
    archiveActivityChanged: options.archiveActivityChanged ?? (() => undefined),
    threadIsBusy: options.threadIsBusy ?? (() => false),
  };
  return {
    mutations: createThreadMutationCommands(host),
    client,
    archiveDestination,
  };
}

type MockClient = ReturnType<typeof clientMock>;

export function clientMock() {
  return {
    request: vi.fn(
      (
        method: string,
        _params: {
          threadId?: string;
          turnId?: string | null;
          name?: string;
          cursor?: string | null;
          sortDirection?: "asc" | "desc";
          includeTurns?: boolean;
        },
      ) => {
        if (method === "thread/name/set") return Promise.resolve({});
        if (method === "thread/section/move") return Promise.resolve({});
        if (method === "thread/read") return Promise.resolve({ thread: archivedThread() });
        if (method === "thread/archive") return Promise.resolve({});
        throw new Error(`Unexpected app-server request: ${method}`);
      },
    ),
  };
}

function archiveDestinationMock(): VaultMarkdownDestination & {
  createMarkdownFile: ReturnType<typeof vi.fn<VaultMarkdownDestination["createMarkdownFile"]>>;
} {
  return {
    normalizePath: (path) => path,
    exists: vi.fn().mockResolvedValue(false),
    createFolder: vi.fn().mockResolvedValue(undefined),
    createMarkdownFile: vi.fn<VaultMarkdownDestination["createMarkdownFile"]>().mockResolvedValue(undefined),
  };
}

export function archivedThread() {
  return threadListRecord({ id: threadId, name: "Archived Thread", historyMode: "legacy" });
}
