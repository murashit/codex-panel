import { vi } from "vitest";
import { createThreadAutoTitleWork } from "../../../../src/features/threads/workflows/thread-auto-title-work";
import type { ThreadMutationCommands } from "../../../../src/features/threads/workflows/thread-mutation-commands";

export function workFixture(generate: () => Promise<string | null>) {
  const generateTitle = vi.fn((_context, _signal: AbortSignal) => generate());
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
