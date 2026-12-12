import { oracleProperty } from "@tanstack/oracles";
import { savedMessages } from "../../../support/archive-note";
import { vi } from "vitest";
import type { AppServerClient } from "../../../../src/app-server/connection/client";
import {
  appServerAgentMessageFixture,
  appServerCompletedTurnFixture,
  appServerUserMessageFixture,
} from "../../../support/app-server-records";
import { archivedThread, clientMock, operationsFixture, threadId } from "./thread-mutation-commands.fixture";
import { definition } from "./thread-mutation-commands.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/threads/workflows/thread-mutation-commands.ts#archiveThread",
    "src/features/threads/workflows/archive-export.ts#exportArchivedThreadMarkdown",
    "src/app-server/services/threads.ts#readThreadForArchiveExport",
    "src/app-server/services/threads.ts#readLegacyThreadForArchiveExport",
    "src/app-server/services/threads.ts#readCompletePaginatedThreadHistory",
    "src/app-server/services/threads.ts#readAllArchiveTurns",
    "src/shared/vault/write-operations.ts#uniqueVaultPath",
    "src/shared/vault/write-operations.ts#ensureVaultFolder",
  ],
  async driver(history, observe) {
    const client = clientMock();
    const question = "Which note needs revision?";
    const answer = "Revise the meeting minutes.";
    const turns = [
      appServerCompletedTurnFixture([appServerUserMessageFixture("q", question), appServerAgentMessageFixture("a", answer)], {
        id: "first",
      }),
      appServerCompletedTurnFixture(
        [appServerUserMessageFixture("q2", question), appServerAgentMessageFixture("a2", "Now revise the agenda.")],
        { id: "next" },
      ),
    ] as const;
    const refusal = "Storage is read-only";
    let archiveFails = true;
    let busy = history === "busy before export";
    const paginated = typeof history === "string" ? history === "incomplete pages" : history.mode === "paginated";
    client.request.mockImplementation(async (method, params) => {
      if (params.threadId !== threadId) throw new Error("Unknown conversation");
      if (method === "thread/read")
        return {
          thread: { ...archivedThread(), historyMode: paginated ? "paginated" : "legacy", turns: params.includeTurns ? turns : [] },
        };
      if (method === "thread/turns/list") {
        const ids = params.sortDirection === "asc" ? ["first", "next"] : ["next", "first"];
        const index = params.cursor == null ? 0 : 1;
        return { data: [{ ...turns[index], id: ids[index], items: [] }], nextCursor: index === 0 ? "second" : null };
      }
      if (method === "thread/items/list") {
        if (params.cursor == null) return { data: turns[0].items.map((item) => ({ turnId: "first", item })), nextCursor: "more" };
        if (history === "incomplete pages") throw new Error("Archive history unavailable");
        return { data: turns[1].items.map((item) => ({ turnId: "next", item })), nextCursor: null };
      }
      if (method !== "thread/archive") throw new Error(`Unexpected request: ${method}`);
      if (archiveFails) throw new Error(refusal);
      return {};
    });
    let connected = false;
    const { mutations, archiveDestination } = operationsFixture({
      client,
      archiveFolder: "Notes/Archive/Chats",
      threadIsBusy: () => busy,
      clientAccess: {
        withClient: async (operation) => {
          connected = true;
          if (history === "busy during connection") busy = true;
          return operation(client as unknown as AppServerClient);
        },
      },
    });
    const files = new Map<string, string>();
    const folders = new Set(["Notes"]);
    const parent = (path: string) => path.slice(0, path.lastIndexOf("/"));
    archiveDestination.exists = async (path) => folders.has(path) || files.has(path);
    archiveDestination.createFolder = async (path) => {
      if (!folders.has(parent(path)) || folders.has(path)) throw new Error(`Cannot create folder: ${path}`);
      folders.add(path);
    };
    archiveDestination.createMarkdownFile.mockImplementation(async (path, markdown) => {
      if (!folders.has(parent(path))) throw new Error(`Missing parent for ${path}`);
      files.set(path, markdown);
      if (history === "busy after export") busy = true;
    });
    const messages = (path: string | null) => savedMessages(files.get(path ?? "") ?? "");
    const afterArchive = vi.fn();
    const archive = (saveMarkdown: boolean) =>
      mutations.archiveThread(threadId, { saveMarkdown, afterArchive }).catch(() => ({ kind: "rejected" as const, exportedPath: null }));
    const first = await archive(true);
    if (typeof history === "string") {
      observe("incomplete archive", {
        connected,
        result: first.kind,
        messages: messages(first.exportedPath),
        noteCount: files.size,
        archived: client.request.mock.calls.some(([method]) => method === "thread/archive"),
      });
      return;
    }
    observe("archive failed after export", {
      result: first.kind,
      reportsCause: first.kind === "failed" && (first.message?.includes(refusal) ?? false),
      messages: messages(first.exportedPath),
      savedInChosenFolder: first.exportedPath != null && parent(first.exportedPath) === "Notes/Archive/Chats",
      archiveConfirmed: afterArchive.mock.calls.length > 0,
    });
    if (!first.exportedPath || !files.has(first.exportedPath)) return;
    const edited = `${files.get(first.exportedPath)}\nMy follow-up note.`;
    files.set(first.exportedPath, edited);
    archiveFails = false;
    const retry = await archive(history.retry === "save again");
    observe("retry", {
      result: retry.kind,
      reportedExportMatchesChoice:
        history.retry === "save again"
          ? retry.exportedPath !== null &&
            retry.exportedPath !== first.exportedPath &&
            parent(retry.exportedPath) === parent(first.exportedPath)
          : retry.exportedPath === null,
      messages: messages(retry.exportedPath),
      editPreserved: files.get(first.exportedPath) === edited,
      noteCount: files.size,
      archiveConfirmed: afterArchive.mock.calls.length === 1,
    });
  },
});
