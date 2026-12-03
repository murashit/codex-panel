import { vi } from "vitest";
import type { ChatSessionSnapshot } from "../../../../src/features/chat/application/state/model";
import {
  type ChatThreadStreamDependencies,
  projectThreadStreamBlocks,
  selectChatPanelThreadStream,
  selectThreadStreamContext,
  threadStreamContext,
} from "../../../../src/features/chat/host/thread-stream/view-projection";

export function threadStreamActionsFixture() {
  return {
    rollbackThread: vi.fn(),
    forkThreadFromTurn: vi.fn(),
    implementPlan: vi.fn(),
    openThreadInAvailableView: vi.fn(),
    openThreadInNewView: vi.fn(),
    openTurnDiff: vi.fn(),
  };
}

export function serverRequestActionsFixture() {
  return {
    resolveApproval: vi.fn(),
    resolveUserInput: vi.fn(),
    skipUserInput: vi.fn(),
    cancelUserInput: vi.fn(),
    resolveMcpElicitation: vi.fn(),
    setApprovalDetailsExpanded: vi.fn(),
    setUserInputDraft: vi.fn(),
    setMcpElicitationField: vi.fn(),
  };
}

export function threadStreamDependenciesFixture(overrides: Partial<ChatThreadStreamDependencies> = {}): ChatThreadStreamDependencies {
  return {
    panelId: "test-panel",
    vaultPath: "/vault",
    setDisclosureOpen: vi.fn(),
    setForkMenuItem: vi.fn(),
    loadOlderTurns: vi.fn(),
    renderObsidianMarkdown: () => () => {},
    renderStreamMarkdown: vi.fn(),
    copyDialogueText: vi.fn(),
    actions: threadStreamActionsFixture(),
    requests: { actions: serverRequestActionsFixture(), consumeAutoFocus: () => false },
    ...overrides,
  };
}

export function projectThreadStream(state: ChatSessionSnapshot, dependencies: ChatThreadStreamDependencies) {
  return {
    blocks: projectThreadStreamBlocks(selectChatPanelThreadStream(state), dependencies, null),
    context: threadStreamContext(selectThreadStreamContext(state), dependencies),
  };
}
