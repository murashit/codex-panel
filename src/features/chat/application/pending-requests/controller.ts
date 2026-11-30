import { answersForPendingUserInput } from "../../domain/pending-requests/drafts";
import { contentForPendingMcpElicitation } from "../../domain/pending-requests/mcp-elicitation";
import {
  type ApprovalAction,
  type McpElicitationAction,
  type McpElicitationContentValue,
  type McpElicitationFieldEdit,
  NON_BLOCKING_USER_INPUT_AUTO_RESOLUTION_MS,
  type PendingApproval,
  type PendingMcpElicitation,
  type PendingRequestId,
  type PendingUserInput,
} from "../../domain/pending-requests/model";
import {
  createApprovalResultItem,
  createMcpElicitationResultItem,
  createUserInputResultItem,
} from "../../domain/pending-requests/result-items";
import type { LocalIdSource } from "../local-id-source";
import type { ChatSessionActor } from "../state/actor";

export interface PendingRequestResponsePort {
  respondApproval(requestId: PendingRequestId, action: ApprovalAction): boolean;
  respondUserInput(requestId: PendingRequestId, answers: Record<string, string> | null): boolean;
  cancelUserInput(requestId: PendingRequestId): boolean;
  respondMcpElicitation(
    requestId: PendingRequestId,
    action: McpElicitationAction,
    content: Record<string, McpElicitationContentValue> | null,
  ): boolean;
}

interface PendingRequestsHost {
  sessionActor: ChatSessionActor;
  responses: PendingRequestResponsePort;
  localItemIds: LocalIdSource;
  addSystemMessage(text: string): void;
}

export class PendingRequests {
  constructor(private readonly host: PendingRequestsHost) {}

  queueApproval(approval: PendingApproval): void {
    this.host.sessionActor.send({ type: "request.approval-queued", approval });
  }

  queueUserInput(input: PendingUserInput): void {
    const pending = input.params.isBlocking
      ? input
      : { ...input, autoResolutionAtMs: Date.now() + NON_BLOCKING_USER_INPUT_AUTO_RESOLUTION_MS };
    this.host.sessionActor.send({ type: "request.user-input-queued", input: pending, deadline: this.deadline });
  }

  queueMcpElicitation(elicitation: PendingMcpElicitation): void {
    this.host.sessionActor.send({ type: "request.mcp-elicitation-queued", elicitation });
  }

  reconcile(): void {
    const state = this.host.sessionActor.getSnapshot();
    const turnId = state.context.activeTurn.turnId;
    for (const approval of state.context.requests.approvals) {
      if (approval.kind !== "humanCommand" && approval.turnId !== turnId) this.resolve(approval.requestId);
    }
  }

  resolve(requestId: PendingRequestId): void {
    this.host.sessionActor.send({ type: "request.resolved", requestId });
  }

  clear(): void {
    this.host.sessionActor.send({ type: "input.deadlines-cleared" });
  }

  resolveApproval(requestId: PendingRequestId, action: ApprovalAction): boolean {
    this.reconcile();
    const approval = this.state.approvals.find((item) => item.requestId === requestId);
    if (!approval) return false;
    if (!this.host.responses.respondApproval(requestId, action)) {
      this.host.addSystemMessage("Could not send approval response because Codex app-server is not connected.");
      return true;
    }
    this.host.sessionActor.send({
      type: "request.resolved",
      requestId,
      resultItem: createApprovalResultItem(approval, action, this.host.localItemIds.next("approval")),
    });
    return true;
  }

  resolveUserInput(requestId: PendingRequestId): boolean {
    const input = this.pendingUserInput(requestId);
    if (!input) return false;
    const answers = answersForPendingUserInput(input);
    if (!this.host.responses.respondUserInput(requestId, answers)) {
      this.host.addSystemMessage("Could not send user input because Codex app-server is not connected.");
      return true;
    }
    this.host.sessionActor.send({
      type: "request.resolved",
      requestId,
      resultItem: createUserInputResultItem(input, answers, "submitted", this.host.localItemIds.next("user-input")),
    });
    return true;
  }

  cancelUserInput(requestId: PendingRequestId): boolean {
    const input = this.pendingUserInput(requestId);
    if (!input) return false;
    if (!this.host.responses.cancelUserInput(requestId)) {
      this.host.addSystemMessage("Could not cancel user input because Codex app-server is not connected.");
      return true;
    }
    this.host.sessionActor.send({
      type: "request.resolved",
      requestId,
      resultItem: createUserInputResultItem(input, {}, "cancelled", this.host.localItemIds.next("user-input")),
    });
    return true;
  }

  skipUserInput(requestId: PendingRequestId): boolean {
    const input = this.pendingUserInput(requestId);
    if (!input || input.params.isBlocking) return false;
    if (!this.host.responses.respondUserInput(requestId, null)) {
      this.host.addSystemMessage("Could not skip user input because Codex app-server is not connected.");
      return true;
    }
    this.resolve(requestId);
    return true;
  }

  setUserInputDraft(requestId: PendingRequestId, questionId: string, value: string, other = false): void {
    const input = this.pendingUserInput(requestId);
    if (!input) return;
    const autoResolutionAtMs = input.params.isBlocking ? null : Date.now() + NON_BLOCKING_USER_INPUT_AUTO_RESOLUTION_MS;
    this.host.sessionActor.send({
      type: "request.user-input-draft-set",
      requestId,
      questionId,
      value,
      other,
      autoResolutionAtMs,
      deadline: this.deadline,
    });
  }

  setMcpElicitationField(requestId: PendingRequestId, fieldId: string, edit: McpElicitationFieldEdit): void {
    this.host.sessionActor.send({ type: "request.mcp-elicitation-field-set", requestId, fieldId, edit });
  }

  resolveMcpElicitation(requestId: PendingRequestId, action: McpElicitationAction): boolean {
    const elicitation = this.state.pendingMcpElicitations.find((item) => item.requestId === requestId);
    if (!elicitation) return false;
    const result = action === "accept" ? contentForPendingMcpElicitation(elicitation) : { valid: true as const, content: null };
    if (!result.valid) return false;
    const content = result.content;
    if (!this.host.responses.respondMcpElicitation(requestId, action, content)) {
      this.host.addSystemMessage("Could not send MCP request response because Codex app-server is not connected.");
      return true;
    }
    this.host.sessionActor.send({
      type: "request.resolved",
      requestId,
      resultItem: createMcpElicitationResultItem(elicitation, action, content, this.host.localItemIds.next("mcp-elicitation")),
    });
    return true;
  }

  private get state() {
    return this.host.sessionActor.getSnapshot().context.requests;
  }

  private pendingUserInput(requestId: PendingRequestId): PendingUserInput | undefined {
    return this.state.pendingUserInputs.find((input) => input.requestId === requestId);
  }

  private readonly deadline = {
    remainingMs: (deadline: number) => Math.max(0, deadline - Date.now()),
    expire: (input: PendingUserInput): void => {
      if (!this.host.responses.respondUserInput(input.requestId, null)) {
        this.host.sessionActor.send({ type: "request.user-input-timeout-failed", input });
        this.host.addSystemMessage("Could not auto-resolve user input because Codex app-server is not connected.");
        return;
      }
      this.resolve(input.requestId);
    },
  };
}
