import { onTestFinished } from "vitest";
import type { ClientRequestParams } from "../../src/app-server/connection/rpc-messages";
import { BUILT_IN_PINNED_THREAD_SECTION_ID } from "../../src/app-server/protocol/thread";
import { AppServerQueryScope } from "../../src/app-server/query/query-scope";
import { ThreadCatalog } from "../../src/app-server/query/thread-catalog/thread-catalog";
import type { ThreadFact } from "../../src/domain/threads/facts";
import type { Thread as AppServerThread } from "../../src/generated/app-server/v2/Thread";
import type { ThreadListResponse } from "../../src/generated/app-server/v2/ThreadListResponse";
import { appServerThreadFixture } from "./app-server-records";

export function threadListRecord(input: Pick<AppServerThread, "id"> & Partial<AppServerThread>): AppServerThread {
  return appServerThreadFixture({
    sessionId: input.id,
    preview: "",
    ephemeral: false,
    historyMode: "paginated",
    modelProvider: "openai",
    createdAt: 1,
    updatedAt: 1,
    status: { type: "idle" },
    cwd: "/vault",
    cliVersion: "codex-test",
    source: "cli",
    turns: [],
    ...input,
  });
}

export type ThreadListReader = (
  archived: boolean,
  cursor?: string | null,
) => Promise<readonly AppServerThread[] | Pick<ThreadListResponse, "data" | "nextCursor">>;

export function threadListClient(read: ThreadListReader, pinned: readonly AppServerThread[] = []) {
  return {
    async request(method: string, params: ClientRequestParams<"thread/list">): Promise<ThreadListResponse> {
      if (method !== "thread/list") throw new Error(`Unexpected request: ${method}`);
      const page =
        params.sectionId === BUILT_IN_PINNED_THREAD_SECTION_ID ? pinned : await read(params.archived ?? false, params.cursor ?? null);
      return {
        ...("data" in page ? page : { data: [...page], nextCursor: null }),
        readStates: null,
        backwardsCursor: null,
      };
    },
  };
}

export function threadCatalogFixture(
  read: ThreadListReader,
  options: { pinned?: readonly AppServerThread[]; onPublishedFacts?: (facts: readonly ThreadFact[]) => void } = {},
) {
  const client = threadListClient(read, options.pinned);
  const scope = new AppServerQueryScope(
    { codexPath: "codex", vaultPath: "/vault" },
    { withClient: (operation) => operation(client as never) },
  );
  onTestFinished(() => scope.dispose());
  return { scope, catalog: new ThreadCatalog(scope, options.onPublishedFacts) };
}
