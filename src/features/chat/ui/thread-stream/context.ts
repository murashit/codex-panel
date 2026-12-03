import type { TurnDiffViewState } from "../../../turn-diff/model";
import type { ApprovalAction, McpElicitationAction, McpElicitationFieldEdit, PendingRequestId } from "../../domain/pending-requests/model";
import type { PlanImplementationTarget } from "../../domain/thread-stream/conversation";
import type { ThreadStreamForkTarget } from "./model";

export type ThreadStreamDisclosureBucket = "details" | "activityGroups" | "textDetails" | "userDialogueExpanded";

export interface ThreadStreamDisclosureState {
  details: ReadonlySet<string>;
  activityGroups: ReadonlySet<string>;
  textDetails: ReadonlySet<string>;
  userDialogueExpanded: ReadonlySet<string>;
}

export interface PendingRequestBlockActions {
  resolveApproval: (requestId: PendingRequestId, action: ApprovalAction) => void;
  resolveUserInput: (requestId: PendingRequestId) => void;
  skipUserInput: (requestId: PendingRequestId) => void;
  cancelUserInput: (requestId: PendingRequestId) => void;
  resolveMcpElicitation: (requestId: PendingRequestId, action: McpElicitationAction) => void;
  setApprovalDetailsExpanded: (requestId: PendingRequestId, expanded: boolean) => void;
  setUserInputDraft: (requestId: PendingRequestId, questionId: string, value: string, other?: boolean) => void;
  setMcpElicitationField: (requestId: PendingRequestId, fieldId: string, edit: McpElicitationFieldEdit) => void;
}

export interface TextItemDetailStateContext {
  disclosures: ThreadStreamDisclosureState;
  onDisclosureToggle: (bucket: ThreadStreamDisclosureBucket, id: string, open: boolean) => void;
}

export interface TextItemContentContext extends TextItemDetailStateContext {
  renderObsidianMarkdown: (parent: HTMLElement, text: string) => () => void;
  renderStreamMarkdown: (parent: HTMLElement, text: string) => undefined;
}

export interface TextItemActionContext extends TextItemDetailStateContext {
  forkMenuItemId: string | null;
  onForkMenuToggle: (itemId: string | null) => void;
  copyText: (text: string) => void;
  onImplementPlan: (target: PlanImplementationTarget) => void;
  onRollback: () => void;
  onFork: (target: ThreadStreamForkTarget, archiveSource: boolean) => void;
}

export interface TextItemMetadataContext extends TextItemDetailStateContext {
  activeThreadId: string | null;
  openTurnDiff: (state: TurnDiffViewState) => void;
}

interface ThreadStreamRenderContext {
  loadOlderTurns: () => void;
  openThreadInNewView: (threadId: string) => void;
  pendingRequests: PendingRequestBlockContext;
}

export interface TextItemContext extends TextItemContentContext, TextItemActionContext, TextItemMetadataContext {}

export interface ThreadStreamContext extends ThreadStreamRenderContext, TextItemContext {}

interface PendingRequestBlockContext {
  controlNamespace: string;
  actions: PendingRequestBlockActions;
  consumeAutoFocus: () => boolean;
}
