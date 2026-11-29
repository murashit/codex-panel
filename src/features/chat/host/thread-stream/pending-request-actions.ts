import type { PendingRequests } from "../../application/pending-requests/controller";
import type { ChatSessionActor } from "../../application/state/actor";
import { approvalDetailsDisclosureId } from "../../domain/pending-requests/disclosure-ids";
import { pendingRequestFocusSignature } from "../../domain/pending-requests/signatures";
import type { PendingRequestBlockActions } from "../../ui/thread-stream/context";

export interface PendingRequestActionsHost {
  sessionActor: ChatSessionActor;
  requests: PendingRequests;
  composerHasFocus: () => boolean;
  focusComposer: () => void;
}

export interface PendingRequestActions {
  readonly actions: PendingRequestBlockActions;
  readonly consumeAutoFocus: () => boolean;
}

export function createPendingRequestActions(host: PendingRequestActionsHost): PendingRequestActions {
  let lastFocusSignature = "";

  const blockActions: PendingRequestActions["actions"] = {
    resolveApproval: (requestId, approvalAction) => {
      if (host.requests.resolveApproval(requestId, approvalAction)) host.focusComposer();
    },
    resolveUserInput: (requestId) => {
      if (host.requests.resolveUserInput(requestId)) host.focusComposer();
    },
    skipUserInput: (requestId) => {
      if (host.requests.skipUserInput(requestId)) host.focusComposer();
    },
    cancelUserInput: (requestId) => {
      if (host.requests.cancelUserInput(requestId)) host.focusComposer();
    },
    resolveMcpElicitation: (requestId, action) => {
      if (host.requests.resolveMcpElicitation(requestId, action)) host.focusComposer();
    },
    setApprovalDetailsExpanded: (requestId, expanded) => {
      host.sessionActor.send({
        type: "ui.disclosure-set",
        bucket: "approvalDetails",
        id: approvalDetailsDisclosureId(requestId),
        open: expanded,
      });
    },
    setUserInputDraft: (requestId, questionId, value, other) => {
      host.requests.setUserInputDraft(requestId, questionId, value, other);
    },
    setMcpElicitationField: (requestId, fieldId, edit) => {
      host.requests.setMcpElicitationField(requestId, fieldId, edit);
    },
  };

  return {
    actions: blockActions,

    consumeAutoFocus: (): boolean => {
      const state = host.sessionActor.getSnapshot();
      const signature = pendingRequestFocusSignature(
        state.context.requests.approvals,
        state.context.requests.pendingUserInputs,
        state.context.requests.pendingMcpElicitations,
      );
      if (!signature) {
        lastFocusSignature = "";
        return false;
      }
      if (signature === lastFocusSignature) return false;
      lastFocusSignature = signature;
      return host.composerHasFocus();
    },
  };
}
