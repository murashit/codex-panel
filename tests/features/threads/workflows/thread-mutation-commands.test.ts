import { describe, expect, it, vi } from "vitest";
import type { AppServerClient } from "../../../../src/app-server/connection/client";
import type { AppServerClientAccess } from "../../../../src/app-server/connection/client-access";
import { createThreadMutationAdapter } from "../../../../src/features/threads/app-server/workflow-adapters";
import type { ArchiveExportDestination } from "../../../../src/features/threads/workflows/archive-export";
import {
  type ArchiveThreadResult,
  createThreadMutationCommands,
  type ThreadMutationCommandsHost,
} from "../../../../src/features/threads/workflows/thread-mutation-commands";
import { DEFAULT_SETTINGS } from "../../../../src/settings/preferences";
import { deferred } from "../../../support/async";
import { threadListRecord } from "../../../support/thread-catalog";

const threadId = "abcdef12-9999";

describe("ThreadMutationCommands", () => {
  it("skips client acquisition when a queued rename was cancelled", async () => {
    const occupiedRename = deferred<object>();
    const client = clientMock();
    client.request.mockImplementationOnce(async (method: string) => {
      if (method !== "thread/name/set") throw new Error(`Unexpected app-server request: ${method}`);
      return occupiedRename.promise;
    });
    const clientAccess: AppServerClientAccess = { withClient: (operation) => operation(client as unknown as AppServerClient) };
    const acquire = vi.spyOn(clientAccess, "withClient");
    const { mutations } = operationsFixture({ clientAccess });
    const controller = new AbortController();

    const occupying = mutations.renameThread(threadId, "Current title");
    await vi.waitFor(() => expect(client.request).toHaveBeenCalledOnce());
    const queued = mutations.renameThread(threadId, "Obsolete title", controller.signal);
    controller.abort();
    occupiedRename.resolve({});

    await Promise.all([occupying, queued]);
    await mutations.renameThread(threadId, "   ");
    expect(acquire).toHaveBeenCalledOnce();
    expect(client.request).toHaveBeenCalledOnce();
  });

  it("skips a rename cancelled while the shared client is connecting", async () => {
    const connected = deferred<void>();
    const acquiring = deferred<void>();
    const client = clientMock();
    const { mutations } = operationsFixture({
      clientAccess: {
        withClient: async (operation) => {
          acquiring.resolve();
          await connected.promise;
          return operation(client as unknown as AppServerClient);
        },
      },
    });
    const controller = new AbortController();
    const save = mutations.renameThread(threadId, "Old draft", controller.signal);
    await acquiring.promise;
    controller.abort();
    connected.resolve();
    await save;
    expect(client.request).not.toHaveBeenCalled();
  });

  it("can retry unpinning after a rejected move", async () => {
    const client = clientMock();
    client.request.mockRejectedValueOnce(new Error("section unavailable"));
    const { mutations } = operationsFixture({ client });

    await expect(mutations.setThreadPinned(threadId, false)).rejects.toThrow("section unavailable");
    client.request.mockClear();
    await mutations.setThreadPinned(threadId, false);
    expect(client.request).toHaveBeenCalledExactlyOnceWith("thread/section/move", { threadId, sectionId: null });
  });

  it("serializes successive names for the same thread", async () => {
    const generatedSave = deferred<object>();
    const client = clientMock();
    client.request.mockImplementationOnce(async (method: string) => {
      if (method !== "thread/name/set") throw new Error(`Unexpected app-server request: ${method}`);
      return generatedSave.promise;
    });
    const { mutations } = operationsFixture({ client });

    const generated = mutations.renameThread(threadId, "Generated title");
    await Promise.resolve();
    const firstManual = mutations.renameThread(threadId, "First manual title");
    const latestManual = mutations.renameThread(threadId, " Latest   manual title ");
    await Promise.resolve();

    expect(client.request).toHaveBeenCalledTimes(1);
    generatedSave.resolve({});
    await Promise.all([generated, firstManual, latestManual]);

    expect(client.request).toHaveBeenNthCalledWith(1, "thread/name/set", { threadId, name: "Generated title" });
    expect(client.request).toHaveBeenNthCalledWith(2, "thread/name/set", { threadId, name: "First manual title" });
    expect(client.request).toHaveBeenNthCalledWith(3, "thread/name/set", { threadId, name: "Latest manual title" });
  });

  it.each([false, true])("rechecks busy state after connection acquisition before archiving with saveMarkdown=%s", async (saveMarkdown) => {
    const connected = deferred<void>();
    const client = clientMock();
    let busy = false;
    const clientAccess: AppServerClientAccess = {
      withClient: async (operation) => {
        await connected.promise;
        return operation(client as unknown as AppServerClient);
      },
    };
    const withClient = vi.spyOn(clientAccess, "withClient");
    const { mutations } = operationsFixture({ client, clientAccess, threadIsBusy: () => busy });
    const operation = mutations.archiveThread(threadId, { saveMarkdown });
    await vi.waitFor(() => expect(withClient).toHaveBeenCalledOnce());
    busy = true;
    connected.resolve();
    await expect(operation).resolves.toEqual({ kind: "blocked", reason: "thread-busy", exportedPath: null });
    expect(client.request).not.toHaveBeenCalled();
  });

  it("does not switch an archive to a replacement connection after exporting", async () => {
    const firstClient = clientMock();
    const replacementClient = clientMock();
    let currentClient = firstClient;
    const clientAccess: AppServerClientAccess = {
      withClient: async (operation) => operation(currentClient as unknown as AppServerClient),
    };
    const { mutations, archiveDestination } = operationsFixture({ client: firstClient, clientAccess });
    const exported = deferred<void>();
    archiveDestination.createMarkdownFile.mockReturnValue(exported.promise);
    const afterArchive = vi.fn();
    const operation = mutations.archiveThread(threadId, { saveMarkdown: true, afterArchive });
    await vi.waitFor(() => expect(archiveDestination.createMarkdownFile).toHaveBeenCalledOnce());
    expect(requestMethods(firstClient)).not.toContain("thread/archive");
    currentClient = replacementClient;
    firstClient.request.mockRejectedValueOnce(new Error("Connection closed."));
    exported.resolve();
    await expect(operation).resolves.toEqual({
      kind: "failed",
      message: "Connection closed.",
      exportedPath: "Archive/Archived Thread abcdef12.md",
    });
    expect(afterArchive).not.toHaveBeenCalled();
    expect(firstClient.request).toHaveBeenCalledWith("thread/archive", { threadId });
    expect(replacementClient.request).not.toHaveBeenCalled();
  });

  it("blocks archive when the thread becomes busy during markdown export", async () => {
    let busy = false;
    const write = deferred<void>();
    const { mutations, client, archiveDestination } = operationsFixture({ threadIsBusy: () => busy });
    archiveDestination.createMarkdownFile.mockReturnValue(write.promise);
    const afterArchive = vi.fn();

    const operation = mutations.archiveThread(threadId, { saveMarkdown: true, afterArchive });
    await vi.waitFor(() => expect(archiveDestination.createMarkdownFile).toHaveBeenCalledOnce());
    busy = true;
    write.resolve();

    await expect(operation).resolves.toEqual({
      kind: "blocked",
      reason: "thread-busy",
      exportedPath: "Archive/Archived Thread abcdef12.md",
    });
    expect(requestMethods(client)).not.toContain("thread/archive");
    expect(afterArchive).not.toHaveBeenCalled();
  });

  it("keeps the committed export when archive fails and writes a separate note on retry", async () => {
    const client = clientMock();
    const request = client.request.getMockImplementation();
    if (!request) throw new Error("Missing request implementation");
    client.request.mockImplementation((method, params) => {
      if (method === "thread/archive") return Promise.reject(new Error("Archive failed."));
      return request(method, params);
    });
    const { mutations, archiveDestination } = operationsFixture({ client });
    const files = new Map<string, string>();
    archiveDestination.exists = async (path) => files.has(path);
    archiveDestination.createMarkdownFile.mockImplementation(async (path, markdown) => {
      files.set(path, markdown);
    });
    const options = { saveMarkdown: true, afterArchive: vi.fn() };
    const firstPath = "Archive/Archived Thread abcdef12.md";
    const secondPath = "Archive/Archived Thread abcdef12 2.md";

    await expect(mutations.archiveThread(threadId, options)).resolves.toEqual({
      kind: "failed",
      message: "Archive failed.",
      exportedPath: firstPath,
    });
    expect([...files.keys()]).toEqual([firstPath]);
    expect(files.get(firstPath)).toContain('thread_id: "abcdef12-9999"');
    expect(options.afterArchive).not.toHaveBeenCalled();
    client.request.mockImplementation(request);
    await expect(mutations.archiveThread(threadId, options)).resolves.toEqual({ kind: "archived", exportedPath: secondPath });
    expect([...files.keys()]).toEqual([firstPath, secondPath]);
    expect(options.afterArchive).toHaveBeenCalledOnce();
  });

  it("does not write or archive when a later history page fails", async () => {
    const pageFailure = new Error("item page failed");
    const client = clientMock();
    client.request.mockImplementation((method: string, params: { threadId?: string; name?: string; cursor?: string | null }) => {
      if (method === "thread/read") {
        return Promise.resolve({ thread: { ...archivedThread(), historyMode: "paginated" as const } });
      }
      if (method === "thread/turns/list") {
        return Promise.resolve({ data: [], nextCursor: null, backwardsCursor: null });
      }
      if (method === "thread/items/list") {
        return params.cursor === null
          ? Promise.resolve({ data: [], nextCursor: "item-page-2", backwardsCursor: null })
          : Promise.reject(pageFailure);
      }
      if (method === "thread/archive") return Promise.resolve({});
      throw new Error(`Unexpected app-server request: ${method}`);
    });
    const { mutations, archiveDestination } = operationsFixture({ client });

    await expect(mutations.archiveThread(threadId, { saveMarkdown: true })).rejects.toBe(pageFailure);

    expect(archiveDestination.createMarkdownFile).not.toHaveBeenCalled();
    expect(requestMethods(client)).not.toContain("thread/archive");
  });

  it("keeps the archive reservation and success callback independent of a failing activity observer", async () => {
    // Capture notification delivery so the observer error stays inside this test.
    const notifications: VoidFunction[] = [];
    const scheduler = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((notify) => {
      notifications.push(notify);
    });
    try {
      const archive = deferred<object>();
      const client = clientMock();
      client.request.mockReturnValue(archive.promise);
      const { mutations } = operationsFixture({
        client,
        archiveActivityChanged: () => {
          throw new Error("render failed");
        },
      });
      const afterArchive = vi.fn();
      const operation = mutations.archiveThread(threadId, { saveMarkdown: false, afterArchive });
      expect(() => notifications.shift()?.()).toThrow("render failed");
      await expect(mutations.archiveThread(threadId)).rejects.toThrow("already in progress");
      expect(client.request).toHaveBeenCalledExactlyOnceWith("thread/archive", { threadId });
      expect(afterArchive).not.toHaveBeenCalled();

      archive.resolve({});
      await expect(operation).resolves.toEqual({ kind: "archived", exportedPath: null });
      expect(() => notifications.shift()?.()).toThrow("render failed");
      expect(afterArchive).toHaveBeenCalledOnce();
      expect(mutations.archivingThreadIds.size).toBe(0);
    } finally {
      scheduler.mockRestore();
    }
  });

  it("archives without reading transcript history when markdown export is disabled", async () => {
    const { mutations, client, archiveDestinationFactory } = operationsFixture();

    await expect(mutations.archiveThread(threadId)).resolves.toEqual({
      kind: "archived",
      exportedPath: null,
    } satisfies ArchiveThreadResult);

    expect(requestMethods(client)).not.toContain("thread/read");
    expect(archiveDestinationFactory).not.toHaveBeenCalled();
    expect(client.request).toHaveBeenCalledWith("thread/archive", { threadId });
  });

  it("restores and deletes archived threads through the shared lifecycle owner", async () => {
    const { mutations, client } = operationsFixture();

    await expect(mutations.restoreThread(threadId)).resolves.toMatchObject({ id: "abcdef12-9999", archived: false });
    await expect(mutations.deleteThread(threadId)).resolves.toBeUndefined();

    expect(client.request).toHaveBeenCalledWith("thread/unarchive", { threadId });
    expect(client.request).toHaveBeenCalledWith("thread/delete", { threadId });
  });
});

function operationsFixture(
  options: {
    clientAccess?: AppServerClientAccess;
    client?: MockClient;
    threadIsBusy?: (threadId: string) => boolean;
    archiveActivityChanged?: () => void;
  } = {},
) {
  const client = options.client ?? clientMock();
  const archiveDestination = archiveDestinationMock();
  const archiveDestinationFactory = vi.fn(() => archiveDestination);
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
        archiveExportEnabled: false,
        archiveExportFolderTemplate: "Archive",
        archiveExportFilenameTemplate: "{{title}} {{shortId}}",
        archiveExportTags: DEFAULT_SETTINGS.archiveExportTags,
      }),
      vaultPath: "/vault",
      vaultConfigDir: "vault-config",
    },
    archiveDestination: archiveDestinationFactory,
    archiveActivityChanged: options.archiveActivityChanged ?? (() => undefined),
    threadIsBusy: options.threadIsBusy ?? (() => false),
  };
  return {
    mutations: createThreadMutationCommands(host),
    client,
    archiveDestination,
    archiveDestinationFactory,
  };
}

type MockClient = ReturnType<typeof clientMock>;

function clientMock() {
  return {
    request: vi.fn((method: string, _params: { threadId?: string; name?: string }) => {
      if (method === "thread/name/set") return Promise.resolve({});
      if (method === "thread/section/move") return Promise.resolve({});
      if (method === "thread/read") return Promise.resolve({ thread: archivedThread() });
      if (method === "thread/archive") return Promise.resolve({});
      if (method === "thread/unarchive") return Promise.resolve({ thread: archivedThread() });
      if (method === "thread/delete") return Promise.resolve({});
      throw new Error(`Unexpected app-server request: ${method}`);
    }),
  };
}

function archiveDestinationMock(): ArchiveExportDestination & {
  createMarkdownFile: ReturnType<typeof vi.fn<ArchiveExportDestination["createMarkdownFile"]>>;
} {
  return {
    normalizePath: (path) => path,
    exists: vi.fn().mockResolvedValue(false),
    createFolder: vi.fn().mockResolvedValue(undefined),
    createMarkdownFile: vi.fn<ArchiveExportDestination["createMarkdownFile"]>().mockResolvedValue(undefined),
  };
}

function archivedThread() {
  return threadListRecord({ id: threadId, name: "Archived Thread", historyMode: "legacy" });
}

function requestMethods(client: { request: ReturnType<typeof vi.fn> }): string[] {
  return client.request.mock.calls.map(([method]) => method);
}
