import { afterEach, beforeEach, vi } from "vitest";
import type { ThreadsViewHost } from "../../../../src/features/threads/view/session";
import type { CodexThreadsView } from "../../../../src/features/threads/view/view.obsidian";
import type { ThreadTitlePort } from "../../../../src/features/threads/workflows/ports";
import { DEFAULT_SETTINGS } from "../../../../src/settings/preferences";
import { notices } from "../../../mocks/obsidian";
import { chatWorkspaceFixture } from "../../../support/chat-obsidian";
import { threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";
import { noThreadActivity, threadMutationCommandsMock } from "../../../support/thread-mutations";

const openViews: CodexThreadsView[] = [];

export function setupView() {
  beforeEach(() => {
    vi.useRealTimers();
    notices.length = 0;
  });
  afterEach(async () => {
    for (const view of openViews.splice(0)) {
      await view.onClose();
      view.unload();
      view.containerEl.remove();
    }
  });
}

export function threadsHost(overrides: Partial<ThreadsViewHost> = {}) {
  return {
    settings: () => DEFAULT_SETTINGS,
    threadCatalog:
      overrides.threadCatalog ?? threadCatalogFixture(async () => [threadListRecord({ id: "thread", preview: "Thread preview" })]).catalog,
    threadActivity: noThreadActivity,
    threadMutations: threadMutationCommandsMock(),
    threadTitlePort: titlePortFixture(),
    openNewPanel: vi.fn<ThreadsViewHost["openNewPanel"]>().mockResolvedValue(undefined),
    openThreadInAvailableView: vi.fn<ThreadsViewHost["openThreadInAvailableView"]>().mockResolvedValue(undefined),
    ...overrides,
  } satisfies ThreadsViewHost;
}

export function titlePortFixture() {
  return {
    persistedContext: vi.fn<ThreadTitlePort["persistedContext"]>().mockResolvedValue(null),
    generateTitle: vi.fn<ThreadTitlePort["generateTitle"]>().mockRejectedValue(new Error("Unexpected title generation.")),
  } satisfies ThreadTitlePort;
}

export async function threadsView(host = threadsHost()) {
  const { CodexThreadsView } = await import("../../../../src/features/threads/view/view.obsidian");
  const containerEl = document.createElement("div");
  const view = new CodexThreadsView(
    {
      app: {
        workspace: chatWorkspaceFixture(),
        vault: {
          adapter: {},
        },
      },
      containerEl,
    } as never,
    {
      attachThreadsView: (runtimeView) => {
        runtimeView.attachRuntime(host);
      },
    },
  );
  openViews.push(view);
  view.load();
  await view.onOpen();
  return view;
}
