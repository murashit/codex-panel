import { errorMessage } from "../../../../domain/text/error-message";
import type { EffectOutcome } from "../effect-outcome";
import { type ActivePanelOperation, activePanelOperationDecision } from "../panel-operation-policy";
import type { ChatSessionActor } from "../state/actor";
import { activeThreadId, type ChatSessionSnapshot, capturePanelTargetLease, forkDraft, panelTargetLeaseIsCurrent } from "../state/model";
import { threadStreamItems, threadStreamRollbackCandidate } from "../state/thread-stream";
import type { ComposerSubmissionAdoption } from "../submission/input-claim";
import { captureForkDisplaySnapshot } from "./fork-display-snapshot";
import { type ForkDraftPreparation, forkDraftRuntime } from "./fork-draft";

export interface ThreadCommandEffects {
  compactThread(threadId: string): Promise<EffectOutcome<void>>;
}

const STATUS_COMPACTION_REQUESTED = "Compaction requested.";

export interface ThreadCommandsHost {
  sessionActor: ChatSessionActor;
  mutations: ThreadManagementMutations;
  effects: ThreadCommandEffects;
  ensureConnected: () => Promise<boolean>;
  addSystemMessage: (text: string) => void;
  setStatus: (status: string) => void;
  openForkDraft: (preparation: ForkDraftPreparation, inNewPanel: boolean) => Promise<void>;
}

interface ThreadManagementMutations {
  renameThread(threadId: string, value: string): Promise<boolean>;
  setThreadPinned(threadId: string, isPinned: boolean): Promise<void>;
  archiveThread(threadId: string, options?: { saveMarkdown?: boolean; afterArchive?: () => void }): Promise<boolean>;
}

export interface ThreadCommands {
  compactActiveThread: () => Promise<void>;
  compactThread: (threadId: string) => Promise<void>;
  archiveThread: (threadId: string, saveMarkdown?: boolean, afterArchive?: () => void) => Promise<void>;
  setThreadPinned: (threadId: string, isPinned: boolean) => Promise<void>;
  forkThread: (threadId: string) => Promise<void>;
  forkThreadFromTurn: (threadId: string, turnId: string | null, archiveSource: boolean) => Promise<void>;
  renameThread: (threadId: string, name: string) => Promise<boolean>;
  rollbackThread: (threadId: string, options?: { adoptPanelTarget?: ComposerSubmissionAdoption["adoptPanelTarget"] }) => Promise<void>;
}

export function createThreadCommands(host: ThreadCommandsHost): ThreadCommands {
  return {
    compactActiveThread: () => compactActiveThread(host),
    compactThread: (threadId) => compactThread(host, threadId),
    archiveThread: (threadId, saveMarkdown, afterArchive) => archiveThread(host, threadId, saveMarkdown, afterArchive),
    setThreadPinned: (threadId, isPinned) => host.mutations.setThreadPinned(threadId, isPinned),
    forkThread: (threadId) => prepareFork(host, threadId, null),
    forkThreadFromTurn: (threadId, turnId, archiveSource) =>
      prepareFork(host, threadId, turnId ? { kind: "through-turn", turnId } : null, archiveSource ? { saveMarkdown: true } : undefined),
    renameThread: (threadId, name) => host.mutations.renameThread(threadId, name),
    rollbackThread: (threadId, options) => rollbackThread(host, threadId, options),
  };
}

async function compactActiveThread(host: ThreadCommandsHost): Promise<void> {
  const threadId = activeThreadId(host.sessionActor.getSnapshot());
  if (!threadId) {
    host.addSystemMessage("No active thread to compact.");
    return;
  }
  await compactThread(host, threadId);
}

async function compactThread(host: ThreadCommandsHost, threadId: string): Promise<void> {
  const state = host.sessionActor.getSnapshot();
  if (activePanelOperationBlocked(host, state, threadId, "compact")) return;
  const lease = capturePanelTargetLease(state);
  const initialThreadId = activeThreadId(state);
  function stillTargetsPanel(): boolean {
    const current = host.sessionActor.getSnapshot();
    return (
      panelTargetLeaseIsCurrent(current, lease) &&
      (!initialThreadId || (initialThreadId === threadId && activeThreadId(current) === threadId))
    );
  }
  try {
    if (!(await host.ensureConnected())) return;
    if (!stillTargetsPanel()) return;
    const effect = await host.effects.compactThread(threadId);
    if (effect.kind === "not-started") return;
    if (!stillTargetsPanel()) return;
    host.addSystemMessage(STATUS_COMPACTION_REQUESTED);
    host.setStatus(STATUS_COMPACTION_REQUESTED);
  } catch (error) {
    if (!stillTargetsPanel()) return;
    host.addSystemMessage(errorMessage(error));
  }
}

async function archiveThread(host: ThreadCommandsHost, threadId: string, saveMarkdown?: boolean, afterArchive?: () => void): Promise<void> {
  const options = {
    ...(saveMarkdown === undefined ? {} : { saveMarkdown }),
    ...(afterArchive ? { afterArchive } : {}),
  };
  await host.mutations.archiveThread(threadId, options);
}

async function prepareFork(
  host: ThreadCommandsHost,
  threadId: string,
  boundary: Extract<ForkDraftPreparation["draft"], { kind: "persistent" }>["boundary"] | null,
  replaceSource?: {
    saveMarkdown: boolean;
    composerText?: string;
    adoptPanelTarget?: ComposerSubmissionAdoption["adoptPanelTarget"];
  },
): Promise<void> {
  const state = host.sessionActor.getSnapshot();
  const draft = forkDraft(state);
  const previous = draft?.kind === "persistent" ? draft : null;
  const sourceThreadId = previous?.sourceThreadId ?? activeThreadId(state);
  if (sourceThreadId !== threadId) {
    host.addSystemMessage("Open the source thread before forking it.");
    return;
  }
  if (activePanelOperationBlocked(host, state, threadId, "fork")) return;
  if (state.hasTag("turn-busy")) {
    host.addSystemMessage("Finish or interrupt the current turn before forking threads.");
    return;
  }
  const stream = state.context.threadStream;
  const turnIds = threadStreamItems(stream).flatMap((item) => (item.turnId ? [item.turnId] : []));
  const latest = turnIds.at(-1);
  const selected = boundary ?? previous?.boundary ?? (latest ? { kind: "through-turn" as const, turnId: latest } : null);
  if (!selected || (boundary && !turnIds.includes(boundary.turnId))) {
    host.addSystemMessage("Could not find a completed turn to fork.");
    return;
  }
  const replacement = replaceSource
    ? previous
      ? previous.replacement
      : { sourceThreadId, sourceLatestTurnId: latest ?? selected.turnId, saveMarkdown: replaceSource.saveMarkdown }
    : undefined;
  const preparation: ForkDraftPreparation = {
    draft: {
      kind: "persistent",
      sourceThreadId,
      boundary: selected,
      ...(replaceSource?.composerText === undefined ? {} : { initialPrompt: replaceSource.composerText }),
      ...(replacement ? { replacement } : {}),
    },
    runtime: forkDraftRuntime(state.context.runtime),
    display: captureForkDisplaySnapshot(stream, !boundary && previous ? { kind: "latest" } : selected),
  };
  replaceSource?.adoptPanelTarget?.(null, replaceSource.composerText);
  await host.openForkDraft(preparation, !replaceSource);
}

async function rollbackThread(
  host: ThreadCommandsHost,
  threadId: string,
  options: { adoptPanelTarget?: ComposerSubmissionAdoption["adoptPanelTarget"] } = {},
): Promise<void> {
  const state = host.sessionActor.getSnapshot();
  if (activePanelOperationBlocked(host, state, threadId, "rollback")) return;
  const candidate = threadStreamRollbackCandidate(state.context.threadStream);
  if (!candidate) {
    host.addSystemMessage("No completed turn to roll back.");
    return;
  }
  await prepareFork(
    host,
    threadId,
    { kind: "before-turn", turnId: candidate.turnId },
    { ...options, saveMarkdown: false, composerText: candidate.text },
  );
}

function activePanelOperationBlocked(
  host: ThreadCommandsHost,
  state: ChatSessionSnapshot,
  threadId: string,
  operation: ActivePanelOperation,
): boolean {
  const targetId = forkDraft(state)?.sourceThreadId ?? activeThreadId(state);
  if (targetId !== threadId) return false;
  const decision = activePanelOperationDecision(state, operation);
  if (decision.kind !== "blocked") return false;
  host.addSystemMessage(decision.message);
  return true;
}
