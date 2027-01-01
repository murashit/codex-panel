import type { SnapshotFrom } from "xstate";
import type { ServerInitialization } from "../../../../domain/runtime/metadata";
import type { ThreadTokenUsage } from "../../../../domain/runtime/usage";
import type { Thread, ThreadReadReceipt } from "../../../../domain/threads/model";
import { type ChatRuntimeState, initialChatRuntimeState } from "../../domain/runtime/state";
import { type ChatRequestState, initialChatRequestState } from "../pending-requests/state";
import type { ForkDraft, ForkReplacement } from "../threads/fork-draft";
import { type ChatComposerState, initialComposerState } from "./composer";
import type { WebReservation } from "./pending-submission";
import type { sessionMachine } from "./session-machine";
import { type ChatThreadStreamState, initialChatThreadStreamState, type LoadedHistoryPage } from "./thread-stream";
import { type ChatActiveTurnState, initialChatActiveTurnState } from "./turn-scope";
import { type ChatUiState, initialUiState } from "./ui";

export type ChatConnectionPhase =
  | { kind: "idle" }
  | { kind: "connecting" }
  | { kind: "connected" }
  | { kind: "failed"; message: string }
  | { kind: "disconnected"; message: string };

export interface ChatConnectionState {
  readonly phase: ChatConnectionPhase;
  readonly statusText: string;
  readonly initializeResponse: ServerInitialization | null;
}

export interface ChatActiveThreadState {
  readonly id: string;
  readonly name: string | null;
  readonly preview: string;
  readonly tokenUsage: ThreadTokenUsage | null;
  readonly lifetime: ActiveThreadLifetime;
  readonly canAcceptDirectInput: boolean | null;
  readonly provenance: Thread["provenance"] | null;
}

export type ActiveThreadLifetime =
  | { readonly kind: "persistent" }
  | { readonly kind: "ephemeral"; readonly mode: "ordinary" }
  | { readonly kind: "ephemeral"; readonly mode: "side-chat"; readonly sourceThreadId: string; readonly sourceThreadTitle: string | null };

export interface ResumeAttempt {
  readonly id: symbol;
  readonly threadId: string;
}

export interface HistoryRead {
  threadId: string;
  revision: number;
  cursor: string | null;
  read(): Promise<LoadedHistoryPage | null>;
  published(): void;
  failed(error: unknown): void;
  started(result: Promise<void>): void;
}

type WithoutRestoreTarget = { threadId?: never; fallbackTitle?: never; provenance?: never };

type Panel =
  | (WithoutRestoreTarget & { ephemeral?: boolean; draft?: never; thread?: never; forkReplacement?: never })
  | (WithoutRestoreTarget & { ephemeral?: never; draft: ForkDraft; thread?: never; forkReplacement?: never })
  | (WithoutRestoreTarget & { ephemeral?: never; draft?: never; thread: ChatActiveThreadState; forkReplacement?: ForkReplacement })
  | {
      ephemeral?: never;
      draft?: never;
      thread?: never;
      threadId: string;
      fallbackTitle: string | null;
      provenance: Thread["provenance"] | null;
      forkReplacement?: ForkReplacement;
    };

interface SessionContextShape {
  resumeAttempt: ResumeAttempt | null;
  historyRead: HistoryRead | null;
  inputClaim: symbol | null;
  panel: Panel;
  connection: ChatConnectionState;
  panelTargetRevision: number;
  newConversationEphemeralDefault: boolean;
  threadReadReceipt: ThreadReadReceipt | null;
  runtime: ChatRuntimeState;
  activeTurn: ChatActiveTurnState;
  threadStream: ChatThreadStreamState;
  pendingSubmission: WebReservation | null;
  requests: ChatRequestState;
  composer: ChatComposerState;
  ui: ChatUiState;
}

export type SessionContext = DeepReadonly<SessionContextShape>;
export type ChatSessionSnapshot = SnapshotFrom<typeof sessionMachine>;

export function initialSessionContext(): SessionContext {
  return {
    historyRead: null,
    inputClaim: null,
    resumeAttempt: null,
    panel: {},
    connection: { phase: { kind: "idle" }, statusText: "Idle", initializeResponse: null },
    panelTargetRevision: 0,
    newConversationEphemeralDefault: false,
    threadReadReceipt: null,
    runtime: initialChatRuntimeState(),
    activeTurn: initialChatActiveTurnState(),
    threadStream: initialChatThreadStreamState(),
    pendingSubmission: null,
    requests: initialChatRequestState(),
    composer: initialComposerState(),
    ui: initialUiState(),
  };
}

export function dataThreadId({ panel }: SessionContext) {
  return "thread" in panel ? panel.thread.id : "threadId" in panel ? panel.threadId : null;
}
export function panelThreadId(state: ChatSessionSnapshot): string | null {
  return dataThreadId(state.context);
}
export function activeThreadState({ context: { panel: details } }: ChatSessionSnapshot) {
  return "thread" in details ? details.thread : null;
}
export function historySourceThreadId({ panel }: SessionContext) {
  if ("draft" in panel) return panel.draft.kind === "persistent" ? panel.draft.sourceThreadId : null;
  return "thread" in panel ? panel.thread.id : null;
}
export function activeThreadId(state: ChatSessionSnapshot) {
  return activeThreadState(state)?.id ?? null;
}
export function forkDraft({ context: { panel: details } }: ChatSessionSnapshot) {
  return "draft" in details ? details.draft : null;
}
export function newConversationEphemeral(state: ChatSessionSnapshot) {
  return state.matches({ display: "empty" }) && emptyPanelEphemeral(state.context);
}
export function emptyPanelEphemeral({ panel, newConversationEphemeralDefault }: SessionContext) {
  return ("ephemeral" in panel ? panel.ephemeral : undefined) ?? newConversationEphemeralDefault;
}
export function isSideChatLifetime(
  lifetime: ActiveThreadLifetime | undefined,
): lifetime is Extract<ActiveThreadLifetime, { mode: "side-chat" }> {
  return lifetime?.kind === "ephemeral" && lifetime.mode === "side-chat";
}

export function awaitingResumeThreadState({ context: { panel: details } }: ChatSessionSnapshot) {
  return "threadId" in details ? details : null;
}
export function pendingForkReplacement({ context: { panel: details } }: ChatSessionSnapshot): ForkReplacement | undefined {
  return "draft" in details && details.draft.kind === "persistent"
    ? details.draft.replacement
    : "forkReplacement" in details
      ? details.forkReplacement
      : undefined;
}
export function panelThreadProvenance(state: ChatSessionSnapshot) {
  return activeThreadState(state)?.provenance ?? awaitingResumeThreadState(state)?.provenance ?? null;
}
type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends ReadonlyMap<infer Key, infer Value>
    ? ReadonlyMap<DeepReadonly<Key>, DeepReadonly<Value>>
    : T extends ReadonlySet<infer Value>
      ? ReadonlySet<DeepReadonly<Value>>
      : T extends readonly unknown[]
        ? { readonly [Index in keyof T]: DeepReadonly<T[Index]> }
        : T extends object
          ? { readonly [Key in keyof T]: DeepReadonly<T[Key]> }
          : T;

export interface PanelTargetLease {
  readonly revision: number;
  readonly threadId: string | null;
}

export function capturePanelTargetLease(state: ChatSessionSnapshot): PanelTargetLease {
  return {
    revision: state.context.panelTargetRevision,
    threadId: panelThreadId(state) || null,
  };
}

export function panelTargetLeaseIsCurrent(state: ChatSessionSnapshot, lease: PanelTargetLease): boolean {
  return state.status === "active" && state.context.panelTargetRevision === lease.revision;
}

export interface ActiveThreadTarget extends PanelTargetLease {
  readonly threadId: string;
}

export function resumedTarget(previous: PanelTargetLease, threadId: string): ActiveThreadTarget {
  return { threadId, revision: previous.threadId === threadId ? previous.revision : previous.revision + 1 };
}

export function contextHasActiveTarget(context: SessionContext, target: ActiveThreadTarget): boolean {
  return context.panelTargetRevision === target.revision && "thread" in context.panel && context.panel.thread.id === target.threadId;
}

export function activeThreadTargetIsCurrent(state: ChatSessionSnapshot, target: ActiveThreadTarget): boolean {
  return state.status === "active" && contextHasActiveTarget(state.context, target);
}

export function activeTurnTargetIsCurrent(state: ChatSessionSnapshot, target: ActiveThreadTarget, turnId: string): boolean {
  return activeThreadTargetIsCurrent(state, target) && state.context.activeTurn.turnId === turnId;
}

export function panelTargetLeasesMatch(left: PanelTargetLease, right: PanelTargetLease): boolean {
  return left.revision === right.revision;
}
