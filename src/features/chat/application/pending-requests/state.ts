import { findPendingRequest, type PendingRequest } from "../../domain/pending-requests/aggregate";
import type {
  McpElicitationFieldEdit,
  PendingApproval,
  PendingMcpElicitation,
  PendingMcpElicitationField,
  PendingRequestId,
  PendingUserInput,
} from "../../domain/pending-requests/model";

export type ChatRequestState = readonly PendingRequest[];

const displayOrder = { approval: 0, input: 1, mcp: 2 };

function queue(state: ChatRequestState, request: PendingRequest): ChatRequestState {
  if (findPendingRequest(state, request.type, request.value.requestId)) return state;
  const index = state.findIndex((item) => displayOrder[item.type] > displayOrder[request.type]);
  return index < 0 ? [...state, request] : [...state.slice(0, index), request, ...state.slice(index)];
}

interface InputDeadline {
  remainingMs(deadline: number): number;
  readonly expire: (input: PendingUserInput) => void;
}

export type RequestAction =
  | { type: "request.approval-queued"; approval: PendingApproval }
  | { type: "request.user-input-queued"; input: PendingUserInput; deadline?: InputDeadline }
  | { type: "request.user-input-timeout-failed"; input: PendingUserInput }
  | { type: "request.mcp-elicitation-queued"; elicitation: PendingMcpElicitation }
  | {
      type: "request.user-input-draft-set";
      requestId: PendingRequestId;
      questionId: string;
      value: string;
      other?: boolean;
      autoResolutionAtMs: number | null;
      deadline?: InputDeadline;
    }
  | { type: "request.mcp-elicitation-field-set"; requestId: PendingRequestId; fieldId: string; edit: McpElicitationFieldEdit };

export function initialChatRequestState(): ChatRequestState {
  return [];
}

export function reduceRequestSlice(state: ChatRequestState, action: RequestAction): ChatRequestState {
  switch (action.type) {
    case "request.approval-queued":
      return queue(state, { type: "approval", value: action.approval });
    case "request.user-input-queued":
      return queue(state, { type: "input", value: action.input });
    case "request.mcp-elicitation-queued":
      return queue(state, { type: "mcp", value: action.elicitation });
    case "request.user-input-timeout-failed": {
      const entry = findPendingRequest(state, "input", action.input.requestId);
      if (entry?.value !== action.input) return state;
      return state.map((item) => (item === entry ? { ...entry, value: { ...action.input, autoResolutionAtMs: null } } : item));
    }
    case "request.user-input-draft-set": {
      const entry = findPendingRequest(state, "input", action.requestId);
      if (!entry) return state;
      const input = entry.value;
      const question = input.params.questions.find((item) => item.id === action.questionId);
      if (!question) return state;
      const edited = { ...question, draft: action.value, ...(action.other ? { otherDraft: action.value } : {}) };
      const questions = input.params.questions.map((item) => (item === question ? edited : item));
      const updated = { ...input, autoResolutionAtMs: action.autoResolutionAtMs, params: { ...input.params, questions } };
      return state.map((item) => (item === entry ? { ...entry, value: updated } : item));
    }
    case "request.mcp-elicitation-field-set": {
      const entry = findPendingRequest(state, "mcp", action.requestId);
      if (!entry) return state;
      const elicitation = entry.value;
      if (elicitation.params.mode !== "form") return state;
      const field = elicitation.params.fields.find((item) => item.id === action.fieldId);
      if (!field) return state;
      const editedField = editMcpElicitationField(field, action.edit);
      if (editedField === field) return state;
      const updated = {
        ...elicitation,
        params: { ...elicitation.params, fields: elicitation.params.fields.map((item) => (item === field ? editedField : item)) },
      };
      return state.map((item) => (item === entry ? { ...entry, value: updated } : item));
    }
  }
}

export function resolveChatRequest(state: ChatRequestState, requestId: PendingRequestId): ChatRequestState {
  const remaining = state.filter((item) => item.value.requestId !== requestId);
  return remaining.length === state.length ? state : remaining;
}

function editMcpElicitationField(field: PendingMcpElicitationField, edit: McpElicitationFieldEdit): PendingMcpElicitationField {
  if (field.value === edit.value) return field;
  switch (field.type) {
    case "string":
    case "number":
    case "integer":
      return edit.type === field.type ? { ...field, value: edit.value } : field;
    case "boolean":
      return edit.type === field.type ? { ...field, value: edit.value } : field;
    case "single-select":
      return edit.type === field.type ? { ...field, value: edit.value } : field;
    case "multi-select":
      return edit.type === field.type ? { ...field, value: edit.value } : field;
  }
}
