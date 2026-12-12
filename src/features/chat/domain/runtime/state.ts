import type { ModelMetadata, ReasoningEffort } from "../../../../domain/runtime/catalog";
import {
  initialRuntimePermissionKnownState,
  initialRuntimePermissionState,
  type RuntimePermissionKnownState,
  type RuntimePermissionState,
} from "../../../../domain/runtime/permissions";
import type { ApprovalsReviewer, RuntimeConfigSnapshot, ServiceTier } from "../../../../domain/runtime/settings";
import type { ThreadTokenUsage } from "../../../../domain/runtime/usage";
import {
  type ActiveCollaborationMode,
  type CollaborationModeIntent,
  type FastModeIntent,
  type PendingRuntimeIntent,
  unchangedCollaborationModeIntent,
  unchangedRuntimeIntent,
} from "./intent";

export interface ChatRuntimeState {
  readonly active: ActiveThreadRuntimeState;
  readonly pending: PendingRuntimeIntentState;
}

export interface ActiveThreadRuntimeState extends RuntimePermissionState, RuntimePermissionKnownState {
  readonly serviceTierKnown: boolean;
  readonly model: string | null;
  readonly modelProvider: string | null;
  readonly reasoningEffort: ReasoningEffort | null;
  readonly collaborationMode: ActiveCollaborationMode;
  readonly serviceTier: ServiceTier | null;
  readonly approvalsReviewer: ApprovalsReviewer | null;
}

export interface PendingRuntimeIntentState {
  readonly model: PendingRuntimeIntent<string>;
  readonly reasoningEffort: PendingRuntimeIntent<ReasoningEffort | null>;
  readonly permissionProfile: PendingRuntimeIntent<string>;
  readonly approvalsReviewer: PendingRuntimeIntent<ApprovalsReviewer>;
  readonly collaborationMode: CollaborationModeIntent;
  readonly fastMode: FastModeIntent;
}

function initialActiveChatRuntimeState(): ActiveThreadRuntimeState {
  return {
    ...initialRuntimePermissionState(),
    ...initialRuntimePermissionKnownState(),
    serviceTierKnown: false,
    model: null,
    modelProvider: null,
    reasoningEffort: null,
    collaborationMode: null,
    serviceTier: null,
    approvalsReviewer: null,
  };
}

function initialPendingRuntimeIntentState(): PendingRuntimeIntentState {
  return {
    model: unchangedRuntimeIntent(),
    reasoningEffort: unchangedRuntimeIntent(),
    permissionProfile: unchangedRuntimeIntent(),
    approvalsReviewer: unchangedRuntimeIntent(),
    collaborationMode: unchangedCollaborationModeIntent(),
    fastMode: unchangedRuntimeIntent(),
  };
}

export function initialChatRuntimeState(): ChatRuntimeState {
  return {
    active: initialActiveChatRuntimeState(),
    pending: initialPendingRuntimeIntentState(),
  };
}

export function matchingIntentKeys<T extends PendingRuntimeIntentState>(pending: T, intents: Partial<T>): (keyof T)[] {
  const matches: (keyof T)[] = [];
  for (const key in intents) {
    if (Object.hasOwn(intents, key) && pending[key] === intents[key]) matches.push(key);
  }
  return matches;
}

export function confirmRuntimeIntentState(state: ChatRuntimeState, intents: Partial<PendingRuntimeIntentState>): ChatRuntimeState {
  const pending = { ...state.pending };
  for (const key of matchingIntentKeys(state.pending, intents)) pending[key] = unchangedRuntimeIntent();
  return { ...state, pending };
}

export interface RuntimeSettingsSnapshot extends ChatRuntimeState {
  runtimeConfig: RuntimeConfigSnapshot | null;
  availableModels: readonly ModelMetadata[];
}

export interface ThreadContextSnapshot {
  runtimeConfig: RuntimeConfigSnapshot | null;
  activeThreadId: string | null;
  tokenUsage: ThreadTokenUsage | null;
  hasThreadTurns: boolean;
}
