import { oracleProperty } from "@tanstack/oracles";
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
    "src/features/threads/workflows/thread-mutation-commands.ts",
    "src/features/threads/workflows/archive-export.ts#exportArchivedThreadMarkdown",
    "src/app-server/services/threads.ts#readThreadForArchiveExport",
    "src/app-server/services/threads.ts#readLegacyThreadForArchiveExport",
    "src/app-server/services/threads.ts#readCompletePaginatedThreadHistory",
    "src/app-server/services/threads.ts#readAllArchiveTurns",
    "src/shared/vault/write-operations.ts#uniqueVaultPath",
    "src/shared/vault/write-operations.ts#ensureVaultFolder",
  ],
  async driver(saveAgain, observe) {
    const client = clientMock();
    const question = "Which note needs revision?";
    const answer = "Revise the meeting minutes.";
    const turn = appServerCompletedTurnFixture([appServerUserMessageFixture("q", question), appServerAgentMessageFixture("a", answer)]);
    const refusal = "Storage is read-only";
    let archiveFails = true;
    let busy = saveAgain === "busy before export";
    const paginated = saveAgain === true || saveAgain === "incomplete pages";
    client.request.mockImplementation(async (method, params) => {
      if (params.threadId !== threadId) throw new Error("Unknown conversation");
      if (method === "thread/read")
        return {
          thread: { ...archivedThread(), historyMode: paginated ? "paginated" : "legacy", turns: params.includeTurns ? [turn] : [] },
        };
      if (method === "thread/turns/list") {
        // Codex lists turns newest first unless ascending order is requested.
        const ids = params.sortDirection === "asc" ? ["first", "next"] : ["next", "first"];
        const index = params.cursor == null ? 0 : 1;
        return { data: [{ ...turn, id: ids[index], items: [] }], nextCursor: index === 0 ? "second" : null };
      }
      if (method === "thread/items/list") {
        if (params.cursor == null) return { data: [{ turnId: "first", item: turn.items[0] }], nextCursor: "more" };
        if (saveAgain === "incomplete pages") throw new Error("Archive history unavailable");
        return { data: [{ turnId: "next", item: turn.items[1] }], nextCursor: null };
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
          if (saveAgain === "busy during connection") busy = true;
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
      if (saveAgain === "busy after export") busy = true;
    });
    const containsConversation = (path: string | null) => {
      const text = files.get(path ?? "") ?? "";
      return text.includes(question) && text.indexOf(answer) > text.indexOf(question);
    };
    const afterArchive = vi.fn();
    const archive = (saveMarkdown: boolean) =>
      mutations.archiveThread(threadId, { saveMarkdown, afterArchive }).catch(() => ({ kind: "rejected" as const, exportedPath: null }));
    const first = await archive(true);
    if (typeof saveAgain === "string") {
      observe("incomplete archive", {
        connected,
        result: first.kind,
        savedConversation: containsConversation(first.exportedPath),
        noteCount: files.size,
        archived: client.request.mock.calls.some(([method]) => method === "thread/archive"),
      });
      return;
    }
    observe("archive failed after export", {
      result: first.kind,
      reportsCause: first.kind === "failed" && (first.message?.includes(refusal) ?? false),
      containsConversation: containsConversation(first.exportedPath),
      savedInChosenFolder: first.exportedPath != null && parent(first.exportedPath) === "Notes/Archive/Chats",
      archiveConfirmed: afterArchive.mock.calls.length > 0,
    });
    if (!first.exportedPath || !files.has(first.exportedPath)) return;
    const edited = `${files.get(first.exportedPath)}\nMy follow-up note.`;
    files.set(first.exportedPath, edited);
    archiveFails = false;
    const retry = await archive(saveAgain);
    observe("retry", {
      result: retry.kind,
      reportedExportMatchesChoice: saveAgain
        ? retry.exportedPath !== null &&
          retry.exportedPath !== first.exportedPath &&
          parent(retry.exportedPath) === parent(first.exportedPath) &&
          containsConversation(retry.exportedPath)
        : retry.exportedPath === null,
      editPreserved: files.get(first.exportedPath) === edited,
      noteCount: files.size,
      archiveConfirmed: afterArchive.mock.calls.length === 1,
    });
  },
});
