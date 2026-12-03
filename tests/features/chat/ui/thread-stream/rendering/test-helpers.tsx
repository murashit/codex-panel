import type { ComponentChild as UiNode } from "preact";
import { act } from "preact/test-utils";
import { onTestFinished } from "vitest";
import type { PendingApproval, PendingUserInput } from "../../../../../../src/features/chat/domain/pending-requests/model";
import type { ThreadStreamItem } from "../../../../../../src/features/chat/domain/thread-stream/items";
import { threadStreamViewBlocks } from "../../../../../../src/features/chat/ui/thread-stream/blocks";
import type {
  PendingRequestBlockActions,
  ThreadStreamContext,
  ThreadStreamDisclosureState,
} from "../../../../../../src/features/chat/ui/thread-stream/context";
import type { ThreadStreamScrollPortBinding } from "../../../../../../src/features/chat/ui/thread-stream/flow-scroll";
import type { ThreadStreamViewBlock } from "../../../../../../src/features/chat/ui/thread-stream/model";
import { pendingRequestBlockNode } from "../../../../../../src/features/chat/ui/thread-stream/pending-request-block.dom";
import { pendingRequestBlockSnapshotFromState } from "../../../../../../src/features/chat/ui/thread-stream/pending-requests";
import { ThreadStreamViewport } from "../../../../../../src/features/chat/ui/thread-stream/stream-blocks";
import { renderUiRoot, unmountUiRoot } from "../../../../../../src/shared/ui/preact-root.dom";
import { serverRequestActionsFixture } from "../../../support/thread-stream-dependencies";

interface TestThreadStreamProjection {
  blocks: readonly ThreadStreamViewBlock[];
  context: ThreadStreamContext;
}

export function projectedThreadStream(context: TestThreadStreamContext): TestThreadStreamProjection {
  const { items, activeTurnId = null, workspaceRoot = "/vault", turnDiffs = new Map(), ...overrides } = context;
  const blocks = threadStreamViewBlocks({
    activeThreadId: "thread",
    activeTurnId,
    workspaceRoot,
    items,
    turnDiffs,
    historyCursor: null,
    loadingHistory: false,
    textActionTargetsByItemId: new Map(),
    pendingRequests: null,
    subagentActivities: new Map(),
    authRecovery: null,
  });
  return { blocks, context: renderingContext(overrides) };
}

type TestThreadStreamContext = Partial<ThreadStreamContext> & {
  activeTurnId?: string | null;
  items: readonly ThreadStreamItem[];
  workspaceRoot?: string;
  turnDiffs?: ReadonlyMap<string, string>;
};

export function testDisclosures(
  overrides: Partial<Record<keyof ThreadStreamDisclosureState, readonly string[]>> = {},
): ThreadStreamDisclosureState {
  return {
    details: new Set(overrides.details),
    activityGroups: new Set(overrides.activityGroups),
    textDetails: new Set(overrides.textDetails),
    userDialogueExpanded: new Set(overrides.userDialogueExpanded),
  };
}

function renderingContext(overrides: Partial<ThreadStreamContext>): ThreadStreamContext {
  const renderText = (parent: HTMLElement, text: string): undefined => {
    parent.textContent = text;
  };
  return {
    activeThreadId: "thread",
    disclosures: testDisclosures(),
    forkMenuItemId: null,
    loadOlderTurns: () => {},
    onDisclosureToggle: () => {},
    onForkMenuToggle: () => {},
    copyText: () => {},
    onImplementPlan: () => {},
    onRollback: () => {},
    onFork: () => {},
    openTurnDiff: () => {},
    openThreadInNewView: () => {},
    renderObsidianMarkdown: (element, text) => {
      renderText(element, text);
      return () => {};
    },
    renderStreamMarkdown: renderText,
    pendingRequests: { controlNamespace: "test-panel", actions: pendingRequestActions(), consumeAutoFocus: () => false },
    ...overrides,
  };
}

export function expectPresent<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected value to be present");
  return value;
}

export function renderThreadStreamBlockElement(block: ThreadStreamViewBlock, context: ThreadStreamContext): HTMLElement {
  const parent = document.createElement("div");
  renderThreadStreamBlocksInAct(parent, { blocks: [block], context });
  const host = expectPresent(parent.querySelector<HTMLElement>(`[data-codex-panel-block-key="${block.key}"]`));
  return expectPresent(host.firstElementChild as HTMLElement | null);
}

export function actEvent(action: () => void): void {
  void act(action);
}

export function renderThreadStreamBlocksInAct(parent: HTMLElement, { blocks, context }: TestThreadStreamProjection): void {
  if (!parent.isConnected) document.body.appendChild(parent);
  renderUiRootInAct(
    parent,
    <ThreadStreamViewport
      state={{
        blocks,
        context,
        scrollPortBinding: noOpThreadStreamScrollPortBinding,
      }}
    />,
  );
}

const noOpThreadStreamScrollPortBinding: ThreadStreamScrollPortBinding = {
  mountScrollPort: () => () => undefined,
};

function renderUiRootInAct(parent: HTMLElement, node: UiNode): void {
  onTestFinished(() => {
    unmountUiRootInAct(parent);
    parent.remove();
  });
  void act(() => {
    renderUiRoot(parent, node);
  });
}

export function unmountUiRootInAct(parent: HTMLElement): void {
  void act(() => {
    unmountUiRoot(parent);
  });
}

export function renderPendingRequestNode(
  parent: HTMLElement,
  approvals: readonly PendingApproval[],
  pendingUserInputs: readonly PendingUserInput[],
  approvalDetails: ReadonlySet<string>,
  actions: PendingRequestBlockActions,
  autoFocusRequested = false,
  consumeAutoFocus?: () => boolean,
  autoFocusSignature = "",
  controlNamespace = "test-panel",
): void {
  const snapshot = pendingRequestBlockSnapshotFromState({
    approvals,
    pendingUserInputs,
    pendingMcpElicitations: [],
    approvalDetails,
  });
  renderUiRootInAct(
    parent,
    pendingRequestBlockNode({
      snapshot,
      actions,
      consumeAutoFocus: autoFocusRequested ? () => true : (consumeAutoFocus ?? (() => false)),
      autoFocusSignature,
      controlNamespace,
    }),
  );
}

export function pendingRequestActions(overrides: Partial<PendingRequestBlockActions> = {}): PendingRequestBlockActions {
  return {
    ...serverRequestActionsFixture(),
    ...overrides,
  };
}

export function withStreamItemContentScrollHeight<T>(scrollHeight: number, fn: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      return this.classList.contains("codex-panel__stream-item-content") ? scrollHeight : 0;
    },
  });
  try {
    return fn();
  } finally {
    if (descriptor) {
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", descriptor);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    }
  }
}

export function pendingUserInput(): PendingUserInput {
  return {
    requestId: 99,
    autoResolutionAtMs: null,
    params: {
      turnId: "turn",
      isBlocking: true,
      questions: [
        {
          id: "scope",
          header: "Scope",
          question: "How broad?",
          isOther: false,
          isSecret: false,
          options: [{ label: "Narrow", description: "Small change" }],
        },
      ],
    },
  };
}

export function pendingOtherUserInput(): PendingUserInput {
  const input = pendingUserInput();
  return {
    ...input,
    params: {
      ...input.params,
      questions: [
        {
          ...expectPresent(input.params.questions[0]),
          isOther: true,
          options: [{ label: "Narrow", description: "Small change" }],
        },
      ],
    },
  };
}

export function pendingFreeformUserInput(): PendingUserInput {
  const input = pendingUserInput();
  return {
    ...input,
    params: {
      ...input.params,
      questions: [
        {
          ...expectPresent(input.params.questions[0]),
          options: null,
        },
      ],
    },
  };
}

export function pendingApproval(): PendingApproval {
  return {
    requestId: 42,
    threadId: "thread",
    kind: "permission",
    turnId: "turn",
    title: "Permission approval",
    summary: "Need network\ncwd: /vault",
    resultSummary: "Need network",
    details: [
      { key: "reason", value: "Need network" },
      { key: "cwd", value: "/vault" },
      { key: "network", value: "enabled" },
    ],
    actionOptions: null,
  };
}
