import { describe, expect, it, vi } from "vitest";
import type { AppServerClient } from "../../../../src/app-server/connection/client";
import type { AppServerClientAccess } from "../../../../src/app-server/connection/client-access";
import { createThreadAutoTitleWork } from "../../../../src/features/threads/workflows/thread-auto-title-work";
import { appServerAgentMessageFixture, appServerTurnFixture } from "../../../support/app-server-records";
import { deferred, expectPending, waitForAsyncWork } from "../../../support/async";
import { archivedThread, clientMock, operationsFixture, threadId } from "./thread-mutation-commands.fixture";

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

  it("does not overwrite a manual title when the generated rename is waiting for a connection", async () => {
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
    const work = createThreadAutoTitleWork({
      mutations,
      titlePort: {
        persistedContext: async () => null,
        generateTitle: async () => "Generated title",
      },
    });
    work.submit(threadId, { userRequest: "Request", assistantResponse: "Response" });
    await acquiring.promise;
    work.applyThreadFact({ type: "thread-renamed", threadId, name: "Manual title" });
    connected.resolve();
    await mutations.renameThread(threadId, "Next manual title");
    expect(client.request).toHaveBeenCalledExactlyOnceWith("thread/name/set", { threadId, name: "Next manual title" });
    work.dispose();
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
    await waitForAsyncWork(() => expect(client.request).toHaveBeenCalledOnce());
    const firstManual = mutations.renameThread(threadId, "First manual title");
    const latestManual = mutations.renameThread(threadId, " Latest   manual title ");
    await Promise.all([expectPending(generated), expectPending(firstManual), expectPending(latestManual)]);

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

  it.each([
    { enabled: true, saveMarkdown: undefined, writesNote: true },
    { enabled: false, saveMarkdown: undefined, writesNote: false },
    { enabled: true, saveMarkdown: false, writesNote: false },
    { enabled: false, saveMarkdown: true, writesNote: true },
  ])(
    "archives with note=$writesNote for preference=$enabled and explicit choice=$saveMarkdown",
    async ({ enabled, saveMarkdown, writesNote }) => {
      const { mutations, archiveDestination, client } = operationsFixture({ archiveExportEnabled: enabled });
      const result = await mutations.archiveThread(threadId, saveMarkdown === undefined ? undefined : { saveMarkdown });
      expect(result.kind).toBe("archived");
      expect(archiveDestination.createMarkdownFile).toHaveBeenCalledTimes(writesNote ? 1 : 0);
      expect(client.request).toHaveBeenCalledWith("thread/archive", { threadId });
    },
  );

  it("saves ordinary vault links as note links but leaves links to the configured metadata folder as paths", async () => {
    const client = clientMock();
    const turn = appServerTurnFixture({
      id: "answered",
      status: "completed",
      itemsView: "full",
      items: [appServerAgentMessageFixture("answer", "[Guide](/vault/Docs/Guide.md) and [config](/vault/vault-config/config.json)")],
    });
    client.request.mockImplementation(async (method) =>
      method === "thread/read" ? { thread: { ...archivedThread(), turns: [turn] } } : {},
    );
    const { mutations, archiveDestination } = operationsFixture({ client });
    await mutations.archiveThread(threadId, { saveMarkdown: true });
    const note = archiveDestination.createMarkdownFile.mock.calls[0]?.[1];
    expect(note).toContain("[Guide](Docs/Guide.md)");
    expect(note).toContain("config (`/vault/vault-config/config.json`)");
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

  it("keeps the conversation available when saving the note fails and allows a successful retry", async () => {
    const { mutations, client, archiveDestination } = operationsFixture();
    const notes = new Map<string, string>();
    archiveDestination.createMarkdownFile
      .mockRejectedValueOnce(new Error("Vault is read-only"))
      .mockImplementation(async (path, markdown) => {
        notes.set(path, markdown);
      });
    const afterArchive = vi.fn();
    const saveAndArchive = () => mutations.archiveThread(threadId, { saveMarkdown: true, afterArchive });

    await expect(saveAndArchive()).rejects.toThrow("Vault is read-only");
    expect(requestMethods(client)).not.toContain("thread/archive");
    expect(afterArchive).not.toHaveBeenCalled();

    const result = await saveAndArchive();
    expect(result.kind).toBe("archived");
    expect(notes.get(result.exportedPath ?? "")).toContain("Archived Thread");
    expect(client.request).toHaveBeenCalledWith("thread/archive", { threadId });
    expect(afterArchive).toHaveBeenCalledOnce();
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
});

function requestMethods(client: { request: ReturnType<typeof vi.fn> }): string[] {
  return client.request.mock.calls.map(([method]) => method);
}
