import { act } from "preact/test-utils";
import { expect, onTestFinished, vi } from "vitest";
import type { ThreadTitleContext } from "../../../../src/domain/threads/title";
import type { ThreadsViewHost } from "../../../../src/features/threads/view/session";
import type { ThreadTitlePort } from "../../../../src/features/threads/workflows/ports";
import { DEFAULT_SETTINGS } from "../../../../src/settings/preferences";
import { Scope } from "../../../mocks/obsidian";
import { chatWorkspaceFixture } from "../../../support/chat-obsidian";
import { expectPresent } from "../../../support/expect-present";
import { textContents } from "../../../support/dom";
import { waitForAsyncWork } from "../../../support/async";
import { type ThreadListReader, threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";
import { noThreadActivity, threadMutationCommandsMock } from "../../../support/thread-mutations";

type ViewOptions = Partial<Omit<ThreadsViewHost, "threadMutations" | "threadTitlePort">> & {
  read?: ThreadListReader;
  context?: ThreadTitleContext | Promise<ThreadTitleContext | null>;
  title?: string | Promise<string | null>;
  mutations?: Partial<ThreadsViewHost["threadMutations"]>;
};

export function threadsHost({
  read = async () => [threadListRecord({ id: "thread", preview: "Thread preview" })],
  threadCatalog = threadCatalogFixture(read).catalog,
  mutations,
  context,
  title,
  ...overrides
}: ViewOptions = {}) {
  return {
    settings: () => DEFAULT_SETTINGS,
    threadCatalog,
    threadActivity: noThreadActivity,
    threadMutations: threadMutationCommandsMock(mutations),
    threadTitlePort: {
      persistedContext: vi.fn<ThreadTitlePort["persistedContext"]>(() => Promise.resolve(context ?? null)),
      generateTitle: vi.fn<ThreadTitlePort["generateTitle"]>(() =>
        title === undefined ? Promise.reject(new Error("Unexpected title generation.")) : Promise.resolve(title),
      ),
    },
    openNewPanel: vi.fn<ThreadsViewHost["openNewPanel"]>().mockResolvedValue(undefined),
    openThreadInAvailableView: vi.fn<ThreadsViewHost["openThreadInAvailableView"]>().mockResolvedValue(undefined),
    ...overrides,
  } satisfies ThreadsViewHost;
}

export async function threadsView(options: ViewOptions = {}) {
  const { CodexThreadsView } = await import("../../../../src/features/threads/view/view.obsidian");
  const host = threadsHost(options);
  const view = new CodexThreadsView(
    { app: { workspace: chatWorkspaceFixture(), vault: { adapter: {} } }, containerEl: document.createElement("div") } as never,
    { attachThreadsView: (runtimeView) => runtimeView.attachRuntime(host) },
  );
  onTestFinished(async () => {
    await view.onClose();
    view.unload();
    view.containerEl.remove();
  });
  view.load();
  await view.onOpen();
  const root = view.containerEl;
  const button = (label: string) => root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  const click = (label: string) => void act(() => expectPresent(button(label)).click());
  return {
    view,
    root,
    host,
    button,
    titlePort: host.threadTitlePort,
    renameField: () => root.querySelector<HTMLInputElement>(".codex-panel-threads__rename-input"),
    press: (key: string) => Scope.press(view.scope, key),
    rowTitles: () => textContents(root, ".codex-panel-threads__row-title"),
    loadMore: () => root.querySelector<HTMLButtonElement>(".codex-panel-threads__load-more"),
    confirmation: () => root.querySelector(".codex-panel__archive-confirm"),
    openArchive: () => click("Archive thread"),
    async openRenameEditor() {
      await view.refresh();
      click("Rename thread");
    },
    async startAutoName() {
      await waitForAsyncWork(() => expect(button("Auto-name thread")?.disabled).toBe(false));
      click("Auto-name thread");
    },
  };
}
