import { vi } from "vitest";
import type { AppServerClient } from "../../../../src/app-server/connection/client";
import { createThreadTitleAdapter } from "../../../../src/features/threads/app-server/workflow-adapters";
import { createThreadRenameEditor, type ThreadRenameEditorHost } from "../../../../src/features/threads/ui/thread-rename-editor";
import { appServerAgentMessageFixture, appServerTurnFixture, appServerUserMessageFixture } from "../../../support/app-server-records";
import { panelThreadFixture } from "../../../support/panel-thread";

export function fixture(overrides: Partial<ThreadRenameEditorHost> = {}) {
  const editor = createThreadRenameEditor({
    threadById: (id) => panelThreadFixture({ id, preview: `${id} draft` }),
    renameThread: vi.fn().mockResolvedValue(undefined),
    persistedContext: vi.fn().mockResolvedValue(null),
    generateTitle: vi.fn().mockResolvedValue("Generated"),
    reportError: vi.fn(),
    ...overrides,
  });
  return { editor };
}

export function savedConversationTitleFixture() {
  const exchanges = [
    {
      id: "orchard",
      question: "How should I prune these apple trees?",
      answer: "Thin the central branches.",
      title: "Pruning apple trees",
    },
    { id: "harbor", question: "What time does the ferry leave?", answer: "It leaves at sunset.", title: "Sunset ferry" },
  ];
  const client = {
    async request(method: string, { threadId, cursor }: { threadId: string; cursor?: string | null }) {
      if (method !== "thread/turns/list") throw new Error(`Unexpected request: ${method}`);
      if (threadId === "orchard" && !cursor) {
        const unanswered = appServerTurnFixture({
          id: "unanswered",
          status: "completed",
          itemsView: "full",
          items: [appServerUserMessageFixture("early", "A request with no reply")],
        });
        return { data: [unanswered], nextCursor: "next" };
      }
      const exchange = exchanges.find(({ id }) => id === threadId);
      const data = exchange
        ? [
            appServerTurnFixture({
              id: "completed",
              status: "completed",
              itemsView: "full",
              items: [appServerUserMessageFixture("question", exchange.question), appServerAgentMessageFixture("answer", exchange.answer)],
            }),
          ]
        : [];
      return { data, nextCursor: null };
    },
  };
  const titles = createThreadTitleAdapter({
    clientAccess: { withClient: (operation) => operation(client as unknown as AppServerClient) },
    settings: () => ({ threadNamingModel: null, threadNamingEffort: null }),
    runner: async ({ prompt }) => {
      const relevant = exchanges.filter(({ question, answer }) => prompt.includes(question) && prompt.includes(answer));
      return JSON.stringify({ title: relevant.length === 1 ? relevant[0]?.title : "Unrecognized conversation" });
    },
  });
  const renameThread = vi.fn<ThreadRenameEditorHost["renameThread"]>(async () => {});
  const persistedContext = vi.fn(titles.persistedContext);
  const generateTitle = vi.fn(titles.generateTitle);
  const reportError = vi.fn();
  return {
    ...fixture({ persistedContext, generateTitle, renameThread, reportError }),
    renameThread,
    persistedContext,
    generateTitle,
    reportError,
  };
}
