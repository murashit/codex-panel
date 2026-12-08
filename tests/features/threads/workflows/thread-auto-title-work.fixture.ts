import { vi } from "vitest";
import type { ThreadTitleContext } from "../../../../src/domain/threads/title";
import { createThreadAutoTitleWork } from "../../../../src/features/threads/workflows/thread-auto-title-work";
import type { ThreadMutationCommands } from "../../../../src/features/threads/workflows/thread-mutation-commands";

export function workFixture(generate: (context: ThreadTitleContext) => Promise<string | null>) {
  const generateTitle = vi.fn((context: ThreadTitleContext, _signal: AbortSignal) => generate(context));
  const renameThread = vi.fn<ThreadMutationCommands["renameThread"]>().mockResolvedValue(undefined);
  const work = createThreadAutoTitleWork({
    titlePort: {
      persistedContext: vi.fn().mockResolvedValue(null),
      generateTitle,
    },
    mutations: { renameThread },
  });
  return { work, generateTitle, renameThread };
}

export function titleContext() {
  return {
    userRequest: "Name this thread.",
    assistantResponse: "Generated from its first completed turn.",
  };
}
