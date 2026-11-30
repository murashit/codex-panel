import { signal } from "@preact/signals";
import type { Thread } from "../../../../src/domain/threads/model";
import type { ChatMetadataSource, ChatThreadGoalQueries, CodexChatHost } from "../../../../src/features/chat/host/contracts";
import { type ChatToolInventoryDisplayQueries, chatResourceSignals } from "../../../../src/features/chat/host/shell/display-resources";
import { threadCatalogPublicationFixture, toolInventoryQueriesFixture } from "./host-contracts";

export function chatSharedSourcesFixture(threads: readonly Thread[] = []): {
  resources: ReturnType<typeof chatResourceSignals>;
  metadata: ChatMetadataSource;
  toolInventoryQueries: ChatToolInventoryDisplayQueries;
  threadGoalQueries: ChatThreadGoalQueries;
  threadCatalog: CodexChatHost["threadCatalog"];
} {
  const sources: Omit<ReturnType<typeof chatSharedSourcesFixture>, "resources"> = {
    metadata: {
      observeModelsResource: () => () => undefined,
      observeMetadataResource: () => () => undefined,
    },
    toolInventoryQueries: toolInventoryQueriesFixture(),
    threadGoalQueries: {
      snapshot: () => null,
      observe: (_threadId, listener) => {
        listener(null, null);
        return () => undefined;
      },
      observeChanges: () => () => undefined,
    },
    threadCatalog: {
      ...threadCatalogPublicationFixture(),
      fetchActiveThreads: async () => threads,
      refreshActiveThreads: async () => undefined,
      activeThreadsSnapshot: () => threads,
      recentActiveThreadsSnapshot: () => threads,
      hasMoreActiveThreads: () => false,
      loadMoreActiveThreads: async () => undefined,
      observeActiveThreadsResult: (listener) => {
        listener({
          value: threads,
          isFetching: false,
          isFetchingNextPage: false,
          hasMore: false,
          error: null,
        });
        return () => undefined;
      },
    },
  };
  return { ...sources, resources: chatResourceSignals(sources.metadata, sources.threadCatalog, signal(undefined)) };
}
