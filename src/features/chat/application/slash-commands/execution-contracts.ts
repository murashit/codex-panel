import type { Thread } from "../../../../domain/threads/model";
import type { ThreadStreamNoticeSection } from "../../domain/thread-stream/items";
import type { ComposerInputSnapshot } from "../composer/input-snapshot";
import type { PreparedInput } from "../composer/prepared-input";
import type { ReconnectPanelOptions } from "../connection/reconnect-command";
import type { ChatRuntimeSettingsCommands } from "../runtime/settings-commands";
import type { ComposerSubmissionClaim } from "../submission/input-claim";
import type { GoalCommands } from "../threads/goal-commands";
import type { ThreadCommands } from "../threads/thread-commands";

export interface SlashCommandExecutionPorts {
  referThread: (thread: Thread, message: string, inputSnapshot: ComposerInputSnapshot) => Promise<PreparedInput>;
  readWebUrl: (url: string, message: string, inputSnapshot: ComposerInputSnapshot, isCurrent: () => boolean) => Promise<PreparedInput>;
  startNewThread: () => Promise<void>;
  resumeThread: (threadId: string) => Promise<void>;
  threadCommands: Pick<ThreadCommands, "forkThread" | "rollbackThread" | "compactThread" | "archiveThread" | "renameThread">;
  reconnect: (options?: ReconnectPanelOptions) => Promise<void>;
  openSideChat: (threadId: string, message?: string) => Promise<void>;
  addSystemMessage: (text: string) => void;
  addStructuredSystemMessage: (text: string, details: ThreadStreamNoticeSection[]) => void;
  runtimeSettings: Pick<
    ChatRuntimeSettingsCommands,
    | "toggleFastMode"
    | "toggleCollaborationMode"
    | "toggleAutoReview"
    | "requestModel"
    | "resetModelToConfig"
    | "requestPermissionProfile"
    | "resetPermissionProfileToConfig"
    | "requestReasoningEffort"
    | "resetReasoningEffortToConfig"
  >;
  goals: Pick<GoalCommands, "activeGoal" | "setObjective" | "setStatus" | "clear">;
  statusDetails: () => ThreadStreamNoticeSection[];
  permissionDetails: () => ThreadStreamNoticeSection[];
  connectionDiagnosticDetails: () => ThreadStreamNoticeSection[];
  toolInventoryDetails: () => ThreadStreamNoticeSection[] | Promise<ThreadStreamNoticeSection[]>;
  modelStatusDetails: () => ThreadStreamNoticeSection[];
  effortStatusDetails: () => ThreadStreamNoticeSection[];
}

export interface SlashCommandExecutionContext extends SlashCommandExecutionPorts {
  activeThreadId: string | null;
  forkSourceThreadId?: string;
  listedThreads: readonly Thread[];
  submission: Pick<ComposerSubmissionClaim, "inputSnapshot" | "isCurrent" | "adoptPanelTarget">;
}

// The outcome describes what happens to the submitted draft. A command can
// consume it even when the command reports an error to the user.
export type SlashCommandExecutionResult =
  | { kind: "consumed" }
  | { kind: "keep-draft" }
  | { kind: "replace-draft"; text: string }
  | { kind: "send-text"; text: string }
  | { kind: "send-input"; input: PreparedInput };

export type SlashCommandHandler<Context = SlashCommandExecutionContext> = (
  context: Context,
  args: string,
) => SlashCommandExecutionResult | Promise<SlashCommandExecutionResult>;
