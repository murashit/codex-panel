import { signal } from "@preact/signals";
import type { Thread } from "../../../../src/domain/threads/model";
import type { ChatMetadataSource, ChatThreadGoalQueries, ChatThreadSource } from "../../../../src/features/chat/host/contracts";
import { type ChatToolInventoryDisplayQueries, chatResourceSignals } from "../../../../src/features/chat/host/shell/display-resources";
import { threadGoalQueriesFixture, toolInventoryQueriesFixture } from "./host-contracts";

export function chatSharedSourcesFixture(threads: readonly Thread[] = []): {
  resources: ReturnType<typeof chatResourceSignals>;
  metadata: ChatMetadataSource;
  toolInventoryQueries: ChatToolInventoryDisplayQueries;
  threadGoalQueries: ChatThreadGoalQueries;
  threadCatalog: ChatThreadSource;
} {
  const sources: Omit<ReturnType<typeof chatSharedSourcesFixture>, "resources"> = {
    metadata: {
      observeModelsResource: () => () => undefined,
      observeMetadataResource: () => () => undefined,
    },
    toolInventoryQueries: toolInventoryQueriesFixture(),
    threadGoalQueries: threadGoalQueriesFixture(),
    threadCatalog: {
      activeThreadsSnapshot: () => threads,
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
