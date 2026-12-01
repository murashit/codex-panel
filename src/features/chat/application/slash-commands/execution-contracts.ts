import type { Thread } from "../../../../domain/threads/model";
import type { ThreadStreamNoticeSection } from "../../domain/thread-stream/items";
import type { ComposerInputSnapshot } from "../composer/input-snapshot";
import type { PreparedInput } from "../composer/prepared-input";
import type { ReconnectPanelOptions } from "../connection/reconnect-command";
import type { ChatRuntimeSettingsCommands } from "../runtime/settings-commands";
import type { ComposerSubmissionAdoption } from "../submission/input-claim";
import type { GoalCommands } from "../threads/goal-commands";
import type { ThreadCommands } from "../threads/thread-commands";
import type { ThreadCommandTarget } from "./arguments";

export interface SlashCommandExecutionPorts {
  referThread: (thread: Thread, message: string, inputSnapshot: ComposerInputSnapshot) => Promise<PreparedInput>;
  readWebUrl: (url: string, message: string, inputSnapshot: ComposerInputSnapshot, isCurrent?: () => boolean) => Promise<PreparedInput>;
  startNewThread: () => Promise<void>;
  resumeThread: (threadId: string) => Promise<void>;
  threadCommands: Pick<ThreadCommands, "forkThread" | "rollbackThread" | "compactThread" | "archiveThread" | "renameThread">;
  reconnect: (options?: ReconnectPanelOptions) => Promise<void>;
  openSideChat?: (threadId: string, message?: string) => Promise<void>;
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
  threadCommandTarget?: ThreadCommandTarget;
  inputSnapshot?: ComposerInputSnapshot;
  submission: ComposerSubmissionAdoption;
}

export type SlashCommandExecutionResult = { sendText: string } | { sendInput: PreparedInput } | { composerDraft: string };

export type SlashCommandHandler<Context = SlashCommandExecutionContext> = (
  context: Context,
  args: string,
) => undefined | Promise<void> | Promise<undefined | SlashCommandExecutionResult>;
