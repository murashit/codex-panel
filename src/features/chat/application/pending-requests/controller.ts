import type { ThreadStreamItem } from "../../domain/thread-stream/items";
import { findPendingRequest } from "../../domain/pending-requests/aggregate";
import { contentForPendingMcpElicitation } from "../../domain/pending-requests/mcp-elicitation";
import {
  type ApprovalAction,
  answersForPendingUserInput,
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
    for (const { type, value: approval } of state.context.requests) {
      if (type !== "approval") continue;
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
    const approval = findPendingRequest(this.state, "approval", requestId)?.value;
    if (!approval) return false;
    return this.finish(requestId, this.host.responses.respondApproval(requestId, action), "send approval response", () =>
      createApprovalResultItem(approval, action, this.host.localItemIds.next("approval")),
    );
  }

  resolveUserInput(requestId: PendingRequestId): boolean {
    const input = findPendingRequest(this.state, "input", requestId)?.value;
    if (!input) return false;
    const answers = answersForPendingUserInput(input);
    return this.finish(requestId, this.host.responses.respondUserInput(requestId, answers), "send user input", () =>
      createUserInputResultItem(input, answers, "submitted", this.host.localItemIds.next("user-input")),
    );
  }

  cancelUserInput(requestId: PendingRequestId): boolean {
    const input = findPendingRequest(this.state, "input", requestId)?.value;
    if (!input) return false;
    return this.finish(requestId, this.host.responses.cancelUserInput(requestId), "cancel user input", () =>
      createUserInputResultItem(input, {}, "cancelled", this.host.localItemIds.next("user-input")),
    );
  }

  skipUserInput(requestId: PendingRequestId): boolean {
    const input = findPendingRequest(this.state, "input", requestId)?.value;
    if (!input || input.params.isBlocking) return false;
    return this.finish(requestId, this.host.responses.respondUserInput(requestId, null), "skip user input");
  }

  setUserInputDraft(requestId: PendingRequestId, questionId: string, value: string, other = false): void {
    const input = findPendingRequest(this.state, "input", requestId)?.value;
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
    const elicitation = findPendingRequest(this.state, "mcp", requestId)?.value;
    if (!elicitation) return false;
    const result = action === "accept" ? contentForPendingMcpElicitation(elicitation) : { valid: true as const, content: null };
    if (!result.valid) return false;
    const content = result.content;
    return this.finish(requestId, this.host.responses.respondMcpElicitation(requestId, action, content), "send MCP request response", () =>
      createMcpElicitationResultItem(elicitation, action, content, this.host.localItemIds.next("mcp-elicitation")),
    );
  }

  private finish(requestId: PendingRequestId, delivered: boolean, operation: string, result?: () => ThreadStreamItem): boolean {
    if (!delivered) this.host.addSystemMessage(`Could not ${operation} because Codex app-server is not connected.`);
    else if (result) this.host.sessionActor.send({ type: "request.resolved", requestId, resultItem: result() });
    else this.resolve(requestId);
    return true;
  }

  private get state() {
    return this.host.sessionActor.getSnapshot().context.requests;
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
