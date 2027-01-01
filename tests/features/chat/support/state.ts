import { initialTransition, transition } from "xstate";
import type { ChatSessionEvent } from "../../../../src/features/chat/application/state/events";
import {
  activeThreadState,
  type ChatActiveThreadState,
  type ChatSessionSnapshot,
  type SessionContext,
} from "../../../../src/features/chat/application/state/model";
import { sessionMachine } from "../../../../src/features/chat/application/state/session-machine";
import type { ChatActiveTurnState } from "../../../../src/features/chat/application/state/turn-scope";

interface RuntimePatch {
  active?: Partial<ChatSessionSnapshot["context"]["runtime"]["active"]>;
  pending?: Partial<ChatSessionSnapshot["context"]["runtime"]["pending"]>;
}

interface SessionFixturePatch {
  connection?: Partial<ChatSessionSnapshot["context"]["connection"]>;
  activeThread?: Partial<Omit<ChatActiveThreadState, "id">> & { id?: string | null };
  runtime?: RuntimePatch;
  activeTurn?: Partial<ChatActiveTurnState>;
  threadStream?: Partial<ChatSessionSnapshot["context"]["threadStream"]>;
  requests?: ChatSessionSnapshot["context"]["requests"];
  composer?: Partial<ChatSessionSnapshot["context"]["composer"]>;
  ui?: Partial<Omit<ChatSessionSnapshot["context"]["ui"], "disclosures">> & {
    disclosures?: Partial<ChatSessionSnapshot["context"]["ui"]["disclosures"]>;
  };
}

export function withSessionFixture(
  snapshot: ChatSessionSnapshot,
  fields: Partial<SessionContext>,
  value = snapshot.value.display,
  panel = snapshot.context.panel,
): ChatSessionSnapshot {
  return sessionMachine.resolveState({ value: { ...snapshot.value, display: value }, context: { ...snapshot.context, ...fields, panel } });
}
export function sessionFixture(patch?: SessionFixturePatch): ChatSessionSnapshot {
  const initial = initialTransition(sessionMachine)[0];
  return patch ? withSessionPatch(initial, patch) : initial;
}

export function withSessionPatch(state: ChatSessionSnapshot, patch: SessionFixturePatch): ChatSessionSnapshot {
  const uiPatch = patch.ui;
  const { disclosures: disclosurePatch, ...uiFieldsPatch } = uiPatch ?? {};
  const thread = patch.activeThread ? activeThreadWithPatch(state, patch.activeThread) : undefined;
  const panel = thread === undefined ? state.context.panel : thread ? { thread } : {};
  const { anchorItemId, turnId, ...activity } = { ...state.context.activeTurn, ...patch.activeTurn };
  if (anchorItemId !== null && turnId !== null) throw new Error("A starting turn cannot also be running.");
  const activeTurn: ChatActiveTurnState =
    anchorItemId === null ? { ...activity, anchorItemId, turnId } : { ...activity, anchorItemId, turnId: null };
  const turnState = activeTurn.turnId !== null ? "running" : activeTurn.anchorItemId !== null ? "starting" : "idle";
  return withSessionFixture(
    state,
    {
      ...(patch.connection ? { connection: { ...state.context.connection, ...patch.connection } } : {}),
      ...(patch.runtime ? { runtime: runtimeWithPatch(state.context.runtime, patch.runtime) } : {}),
      ...(patch.activeTurn ? { activeTurn } : {}),
      ...(patch.threadStream ? { threadStream: { ...state.context.threadStream, ...patch.threadStream } } : {}),
      ...(patch.requests ? { requests: patch.requests } : {}),
      ...(patch.composer ? { composer: { ...state.context.composer, ...patch.composer } } : {}),
      ...(uiPatch
        ? {
            ui: {
              ...state.context.ui,
              ...uiFieldsPatch,
              ...(disclosurePatch ? { disclosures: { ...state.context.ui.disclosures, ...disclosurePatch } } : {}),
            },
          }
        : {}),
    },
    "thread" in panel ? { active: turnState } : thread === undefined ? state.value.display : { empty: "ready" },
    panel,
  );
}

function activeThreadWithPatch(
  state: ChatSessionSnapshot,
  patch: NonNullable<SessionFixturePatch["activeThread"]>,
): ChatActiveThreadState | null {
  if (patch.id === null) {
    return null;
  }
  const current = activeThreadState(state);
  const id = patch.id ?? current?.id;
  if (!id) throw new Error("An active thread fixture patch requires a thread id.");
  return {
    id,
    name: patch.name === undefined ? (current?.name ?? null) : patch.name,
    preview: patch.preview === undefined ? (current?.preview ?? "") : patch.preview,
    tokenUsage: patch.tokenUsage === undefined ? (current?.tokenUsage ?? null) : patch.tokenUsage,
    lifetime: patch.lifetime ?? current?.lifetime ?? { kind: "persistent" },
    canAcceptDirectInput: patch.canAcceptDirectInput === undefined ? (current?.canAcceptDirectInput ?? null) : patch.canAcceptDirectInput,
    provenance: patch.provenance === undefined ? (current?.provenance ?? null) : patch.provenance,
  };
}

function runtimeWithPatch(
  runtime: ChatSessionSnapshot["context"]["runtime"],
  patch: RuntimePatch,
): ChatSessionSnapshot["context"]["runtime"] {
  return {
    active: {
      ...runtime.active,
      ...(patch.active && "serviceTier" in patch.active ? { serviceTierKnown: true } : {}),
      ...(patch.active && "approvalPolicy" in patch.active ? { approvalPolicyKnown: true } : {}),
      ...(patch.active && "sandboxPolicy" in patch.active ? { sandboxPolicyKnown: true } : {}),
      ...(patch.active && "activePermissionProfile" in patch.active ? { permissionProfileKnown: true } : {}),
      ...patch.active,
    },
    pending: {
      ...runtime.pending,
      ...patch.pending,
    },
  };
}

export function transitionSession(state: ChatSessionSnapshot, event: ChatSessionEvent): ChatSessionSnapshot {
  return transition(sessionMachine, state, event)[0];
}

export function activeRunningState(): ChatSessionSnapshot {
  return transitionSession(sessionFixture({ activeThread: { id: "thread-active" } }), {
    type: "turn.started",
    threadId: "thread-active",
    turnId: "turn-active",
  });
}

export function pendingApprovals(state: ChatSessionSnapshot) {
  return state.context.requests.filter((item) => item.type === "approval").map((item) => item.value);
}

export function pendingInputs(state: ChatSessionSnapshot) {
  return state.context.requests.filter((item) => item.type === "input").map((item) => item.value);
}

export function pendingElicitations(state: ChatSessionSnapshot) {
  return state.context.requests.filter((item) => item.type === "mcp").map((item) => item.value);
}
