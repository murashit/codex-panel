/**
 * An archive retry must preserve the exported note and any edits made after the first attempt.
 *
 * ```ts
 * mutations.archiveThread(id, { saveMarkdown: false, afterArchive }) // → retries the archive without writing another note
 * ```
 */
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
    let serverAccepted = false;
    let busy = history === "busy before export";
    const paginated = typeof history === "string" ? history === "incomplete pages" : history.mode === "paginated";
    client.request.mockImplementation(async (method, params) => {
      if (params.threadId !== threadId) throw new Error("Unknown conversation");
      if (method === "thread/read")
        return {
          thread: { ...archivedThread(), historyMode: paginated ? "paginated" : "legacy", turns: params.includeTurns ? turns : [] },
        };
      if (method === "thread/turns/list") {
        const ordered = params.sortDirection === "asc" ? turns : [...turns].reverse();
        return page(
          ordered.map((turn) => ({ ...turn, items: [] })),
          params.cursor,
          "second",
          1,
        );
      }
      if (method === "thread/items/list") {
        if (params.cursor != null && history === "incomplete pages") throw new Error("Archive history unavailable");
        const entries = turns
          .filter((turn) => params.turnId == null || params.turnId === turn.id)
          .flatMap((turn) => turn.items.map((item) => ({ turnId: turn.id, item })));
        if (params.sortDirection === "desc") entries.reverse();
        return page(entries, params.cursor, "more", 2);
      }
      if (method !== "thread/archive") throw new Error(`Unexpected request: ${method}`);
      if (archiveFails) throw new Error(refusal);
      serverAccepted = true;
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
      serverAccepted,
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
      serverAccepted,
      archiveConfirmed: afterArchive.mock.calls.length === 1,
    });
  },
});

function page<T>(entries: T[], cursor: string | null | undefined, next: string, size: number) {
  if (cursor != null && cursor !== next) throw new Error(`Unknown archive cursor: ${cursor}`);
  if (cursor === next) return { data: entries.slice(size), nextCursor: null };
  return { data: entries.slice(0, size), nextCursor: entries.length > size ? next : null };
}
