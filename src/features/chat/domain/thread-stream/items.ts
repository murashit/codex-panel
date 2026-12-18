import type { AgentCoordinationUpdate } from "./agent-coordination";
import type { ThreadStreamItemProvenance } from "./provenance";

type ThreadStreamRole = "user" | "assistant" | "system" | "tool";
export type ExecutionState = "running" | "completed" | "failed" | null;
export type ThreadStreamExecutionState = Exclude<ExecutionState, null>;
export const RUNNING_EXECUTION_STATE: ThreadStreamExecutionState = "running";
type DialogueState = "streaming" | "completed";

interface ThreadStreamBase<Kind extends string, Role extends ThreadStreamRole = "tool"> {
  readonly id: string;
  readonly kind: Kind;
  readonly role: Role;
  readonly turnId?: string;
  readonly sourceItemId?: string;
  readonly provenance?: ThreadStreamItemProvenance;
  readonly executionState?: ExecutionState;
}

export type ThreadStreamPrimaryTarget =
  | {
      readonly kind: "path";
      readonly path: string;
    }
  | {
      readonly kind: "value";
      readonly value: string;
    };

export interface ThreadStreamDiagnosticSection {
  readonly title: string;
  readonly body: string;
}

interface ThreadStreamWebSearchDetails {
  readonly action?: string;
  readonly query?: string;
  readonly url?: string;
  readonly pattern?: string;
}

interface ThreadStreamImageGenerationDetails {
  readonly savedPath?: string;
  readonly revisedPrompt?: string | null;
  readonly result?: string;
}

interface ThreadStreamHookRunDetails {
  readonly eventName: string;
  readonly statusMessage?: string;
  readonly durationMs?: string;
  readonly entries: readonly { readonly kind: string; readonly text: string }[];
}

export interface ThreadStreamAuditFact {
  readonly key: string;
  readonly value: string;
}

export interface ThreadStreamNoticeSection {
  readonly title?: string;
  readonly auditFacts?: readonly ThreadStreamAuditFact[];
  readonly body?: string;
}

interface ThreadStreamApprovalResultDetails {
  readonly status: string;
  readonly scope: "session" | "turn" | "command" | "rule";
  readonly request: string;
  readonly auditFacts: readonly ThreadStreamAuditFact[];
}

export interface ThreadStreamUserInputQuestionResult {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly answer?: string;
}

interface ThreadStreamReviewResultDetails {
  readonly auditFacts: readonly ThreadStreamAuditFact[];
  readonly originalMessage?: string;
  readonly assessmentMessage?: string;
}

export type CommandThreadStreamTarget =
  | {
      readonly kind: "read";
      readonly path?: string;
      readonly name: string;
    }
  | {
      readonly kind: "search";
      readonly query?: string;
      readonly path?: string;
    }
  | {
      readonly kind: "listFiles";
      readonly path?: string;
    }
  | {
      readonly kind: "command";
      readonly commandLine: string;
    };

interface ThreadStreamDialogueBase<Role extends "user" | "assistant"> extends ThreadStreamBase<"dialogue", Role> {
  readonly text: string;
  readonly clientId?: string;
  readonly referencedFiles?: readonly ThreadStreamFileReference[];
  readonly contextAttachments?: readonly ThreadStreamContextAttachment[];
}

export interface UserThreadStreamDialogueItem extends ThreadStreamDialogueBase<"user"> {
  readonly copyText?: string;
  readonly dialogueKind: "user";
  readonly dialogueState?: never;
}

export interface AssistantThreadStreamDialogueItem extends ThreadStreamDialogueBase<"assistant"> {
  readonly dialogueKind: "assistantResponse" | "proposedPlan";
  readonly dialogueState: DialogueState;
  readonly executionState?: never;
}

export type ThreadStreamDialogueItem = UserThreadStreamDialogueItem | AssistantThreadStreamDialogueItem;

export interface ThreadStreamFileReference {
  readonly name: string;
  readonly path: string;
}

export interface ThreadStreamContextAttachment {
  readonly label: string;
  readonly detail?: string;
}

export interface SystemThreadStreamItem extends ThreadStreamBase<"system", "system"> {
  readonly text: string;
  readonly noticeSections?: readonly ThreadStreamNoticeSection[];
}

interface TextToolItem<Kind extends string> extends ThreadStreamBase<Kind> {
  readonly text: string;
}

export interface GoalThreadStreamItem extends TextToolItem<"goal"> {
  readonly action: string;
  readonly objective?: string;
}

interface UserInputResultThreadStreamItem extends TextToolItem<"userInputResult"> {
  readonly questions: readonly ThreadStreamUserInputQuestionResult[];
}

export interface ApprovalResultThreadStreamItem extends TextToolItem<"approvalResult"> {
  readonly approval: ThreadStreamApprovalResultDetails;
}

export interface ReviewResultThreadStreamItem extends TextToolItem<"reviewResult"> {
  readonly reviewKind: "automaticResult" | "message";
  readonly review?: ThreadStreamReviewResultDetails;
}

interface ToolOutput<Kind extends string> extends ThreadStreamBase<Kind> {
  readonly output?: string;
  readonly resultLabel?: string | null;
}

export interface CommandThreadStreamItem extends ToolOutput<"command"> {
  readonly statusLabel: string;
  readonly commandTarget: CommandThreadStreamTarget;
  readonly command: string;
  readonly cwd: string;
  readonly exitCode?: number;
  readonly durationMs?: number;
}

export interface ThreadStreamFileChange {
  readonly kind: string;
  readonly path: string;
  readonly diff: string;
}

export interface FileChangeThreadStreamItem extends ToolOutput<"fileChange"> {
  readonly statusLabel: string;
  readonly changes: readonly ThreadStreamFileChange[];
}

interface ToolThreadStreamBase<Kind extends string> extends ToolOutput<Kind> {
  readonly statusLabel?: string;
  readonly text?: string;
  readonly toolName?: string;
  readonly primaryTarget?: ThreadStreamPrimaryTarget;
  readonly operation?: string;
}

export interface ToolCallThreadStreamItem extends ToolThreadStreamBase<"tool"> {
  readonly diagnostics?: readonly ThreadStreamDiagnosticSection[];
  readonly webSearch?: ThreadStreamWebSearchDetails;
  readonly imageGeneration?: ThreadStreamImageGenerationDetails;
}

export interface HookThreadStreamItem extends ToolThreadStreamBase<"hook"> {
  readonly hookRun?: ThreadStreamHookRunDetails;
}

export interface ReasoningThreadStreamItem extends ToolThreadStreamBase<"reasoning"> {
  readonly text: string;
}

interface TaskProgressStep {
  readonly step: string;
  readonly status: "pending" | "inProgress" | "completed";
}

export interface TaskProgressThreadStreamItem extends ThreadStreamBase<"taskProgress"> {
  readonly text?: string;
  readonly explanation: string | null;
  readonly steps: readonly TaskProgressStep[];
}

export interface AgentStateSummary {
  readonly threadId: string;
  readonly status: string;
  readonly executionState: ExecutionState;
  readonly message: string | null;
}

interface AgentTargetSummary {
  readonly threadId: string;
  readonly label?: string;
}

export interface AgentThreadStreamItem extends ThreadStreamBase<"agent"> {
  readonly text?: string;
  readonly action: string;
  readonly coordinationUpdate: AgentCoordinationUpdate;
  readonly status: string;
  readonly senderThreadId: string | null;
  readonly targets: readonly AgentTargetSummary[];
  readonly prompt: string | null;
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  readonly agents: readonly AgentStateSummary[];
}

export type ThreadStreamItem =
  | ThreadStreamDialogueItem
  | SystemThreadStreamItem
  | GoalThreadStreamItem
  | UserInputResultThreadStreamItem
  | CommandThreadStreamItem
  | FileChangeThreadStreamItem
  | ToolCallThreadStreamItem
  | HookThreadStreamItem
  | ReasoningThreadStreamItem
  | TextToolItem<"wait">
  | ThreadStreamBase<"contextCompaction">
  | TaskProgressThreadStreamItem
  | AgentThreadStreamItem
  | ApprovalResultThreadStreamItem
  | ReviewResultThreadStreamItem;
