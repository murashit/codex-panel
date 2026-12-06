import { vi } from "vitest";
import { createThreadRenameEditor, type ThreadRenameEditorHost } from "../../../../src/features/threads/ui/thread-rename-editor";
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
