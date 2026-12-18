import type { ModelMetadata, ReasoningEffort } from "../../../../domain/runtime/catalog";
import { initialRuntimePermissionKnownState, initialRuntimePermissionState } from "../../../../domain/runtime/permissions";
import type { ApprovalsReviewer, RuntimeConfigSnapshot } from "../../../../domain/runtime/settings";
import type { ThreadTokenUsage } from "../../../../domain/runtime/usage";
import type { ThreadRuntimeSnapshot } from "../../../../domain/threads/model";
import {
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

export interface ActiveThreadRuntimeState extends ThreadRuntimeSnapshot {
  readonly serviceTierKnown: boolean;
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
