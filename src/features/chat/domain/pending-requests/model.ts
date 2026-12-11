export type PendingRequestId = string | number;

export const NON_BLOCKING_USER_INPUT_AUTO_RESOLUTION_MS = 120_000;

type SimpleApprovalAction = "accept" | "accept-session" | "decline" | "cancel";
export type ApprovalActionIntent = SimpleApprovalAction | "accept-rule" | "decline-rule";

export interface ApprovalDetailRow {
  key: string;
  value: string;
}

interface ApprovalOptionAction {
  kind: "approval-option";
  optionId: string;
  intent: ApprovalActionIntent;
}

export type ApprovalAction = SimpleApprovalAction | ApprovalOptionAction;

export interface PendingApprovalOption<Action extends ApprovalAction = ApprovalAction> {
  id: string;
  label: string;
  action: Action;
}

export type PendingCommandApprovalOption = PendingApprovalOption<ApprovalOptionAction>;

interface PendingApprovalBase {
  requestId: PendingRequestId;
  threadId: string;
  turnId: string | null;
  title: string;
  summary: string;
  resultSummary: string;
  details: readonly ApprovalDetailRow[];
}

export type PendingApproval = PendingApprovalBase &
  (
    | {
        kind: "command" | "humanCommand";
        actionOptions: readonly [PendingCommandApprovalOption, ...PendingCommandApprovalOption[]];
      }
    | { kind: "fileChange" | "permission"; actionOptions: null }
  );

interface PendingUserInputOption {
  label: string;
  description: string;
}

export interface PendingUserInputQuestion {
  draft?: string;
  otherDraft?: string;
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: readonly PendingUserInputOption[] | null;
}

interface PendingUserInputParams {
  turnId: string;
  questions: readonly PendingUserInputQuestion[];
  isBlocking: boolean;
}

export interface PendingUserInput {
  requestId: PendingRequestId;
  params: PendingUserInputParams;
  autoResolutionAtMs: number | null;
}

export type McpElicitationAction = "accept" | "decline" | "cancel";

export type McpElicitationContentValue = string | number | boolean | readonly string[];

export interface PendingMcpElicitationOption {
  value: string;
  label: string;
}

interface PendingMcpElicitationFieldBase {
  id: string;
  title: string;
  description: string | null;
  required: boolean;
}

export type PendingMcpElicitationField =
  | (PendingMcpElicitationFieldBase & {
      type: "string";
      value: string;
      minLength?: number;
      maxLength?: number;
    })
  | (PendingMcpElicitationFieldBase & {
      type: "number" | "integer";
      value: string;
      minimum?: number;
      maximum?: number;
    })
  | (PendingMcpElicitationFieldBase & {
      type: "boolean";
      value: boolean;
    })
  | (PendingMcpElicitationFieldBase & {
      type: "single-select";
      options: readonly PendingMcpElicitationOption[];
      value: string | null;
      minLength?: number;
      maxLength?: number;
    })
  | (PendingMcpElicitationFieldBase & {
      type: "multi-select";
      options: readonly PendingMcpElicitationOption[];
      value: readonly string[];
      minItems?: bigint;
      maxItems?: bigint;
    });

export type McpElicitationFieldEdit =
  | { type: "string" | "number" | "integer"; value: string }
  | { type: "boolean"; value: boolean }
  | { type: "single-select"; value: string | null }
  | { type: "multi-select"; value: readonly string[] };

export interface PendingMcpElicitation {
  requestId: PendingRequestId;
  params: {
    turnId: string | null;
    serverName: string;
    environmentId: string | null;
    message: string;
  } & ({ mode: "form"; fields: readonly PendingMcpElicitationField[] } | { mode: "url"; url: string });
}

export function approvalActionKind(action: ApprovalAction): ApprovalActionIntent {
  return typeof action === "object" ? action.intent : action;
}

export function defaultPendingApprovalOptions(): PendingApprovalOption[] {
  return [
    { id: "accept", label: "Allow", action: "accept" },
    { id: "accept-session", label: "Allow session", action: "accept-session" },
    { id: "decline", label: "Deny", action: "decline" },
    { id: "cancel", label: "Cancel", action: "cancel" },
  ];
}

export function userInputAnswer(question: PendingUserInputQuestion): string {
  return question.draft ?? question.options?.[0]?.label ?? "";
}

export function answersForPendingUserInput(input: PendingUserInput): Record<string, string> {
  return Object.fromEntries(input.params.questions.map((question) => [question.id, userInputAnswer(question)]));
}

export function approvalDetailsDisclosureId(requestId: PendingRequestId): string {
  return JSON.stringify(requestId);
}
