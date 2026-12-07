import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import {
  appServerAgentMessageFixture,
  appServerCompletedTurnFixture,
  appServerUserMessageFixture,
} from "../../../support/app-server-records";
import { archivedThread, clientMock, operationsFixture, threadId } from "./thread-mutation-commands.fixture";
import { definition } from "./thread-mutation-commands.model";

oracleProperty({
  ...definition,
  owns: ["src/features/threads/workflows/thread-mutation-commands.ts"],
  async driver(saveAgain, observe) {
    const client = clientMock();
    const question = "Which note needs revision?";
    const answer = "Revise the meeting minutes.";
    const turn = appServerCompletedTurnFixture([appServerUserMessageFixture("q", question), appServerAgentMessageFixture("a", answer)]);
    let archiveFails = true;
    client.request.mockImplementation(async (method) => {
      if (method === "thread/read") return { thread: { ...archivedThread(), turns: [turn] } };
      if (method !== "thread/archive") throw new Error(`Unexpected request: ${method}`);
      if (archiveFails) throw new Error("Archive unavailable");
      return {};
    });
    const { mutations, archiveDestination } = operationsFixture({ client });
    const files = new Map<string, string>();
    archiveDestination.exists = async (path) => files.has(path);
    archiveDestination.createMarkdownFile.mockImplementation(async (path, markdown) => {
      files.set(path, markdown);
    });
    const containsConversation = (path: string | null) => {
      const text = files.get(path ?? "");
      return Boolean(text?.includes(question) && text.includes(answer));
    };
    const afterArchive = vi.fn();
    const first = await mutations.archiveThread(threadId, { saveMarkdown: true, afterArchive });
    observe("archive failed after export", [first.kind, containsConversation(first.exportedPath), afterArchive.mock.calls.length > 0]);
    if (!first.exportedPath || !files.has(first.exportedPath)) return;
    const edited = `${files.get(first.exportedPath)}\nMy follow-up note.`;
    files.set(first.exportedPath, edited);
    archiveFails = false;
    const retry = await mutations.archiveThread(threadId, { saveMarkdown: saveAgain, afterArchive });
    observe("retry", [
      retry.kind,
      saveAgain ? retry.exportedPath !== first.exportedPath && containsConversation(retry.exportedPath) : retry.exportedPath === null,
      files.get(first.exportedPath) === edited,
      files.size,
      afterArchive.mock.calls.length === 1,
    ]);
  },
});
