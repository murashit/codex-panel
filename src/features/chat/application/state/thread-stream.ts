import { threadStreamUserRoles } from "../../domain/thread-stream/conversation";
import {
  type HistoryReadMode,
  historyHasPriorTurns,
  type PromptContext,
  pendingPromptReferences,
  promptContext,
  readHistoryWithContext,
  type ThreadHistoryPage,
} from "../../domain/thread-stream/history";
import type { ThreadStreamItem, UserThreadStreamDialogueItem } from "../../domain/thread-stream/items";
import { isOptimisticUserDialogue, matchesOptimisticUserDialogue } from "../../domain/thread-stream/local-dialogue-ids";
import {
  appendDialogueDelta,
  appendTextStreamingDelta,
  appendToolOutputStreamingDelta,
  streamedItemOutputThreadStreamItem,
} from "../../domain/thread-stream/streaming-items";
import { ThreadTranscript } from "../../domain/thread-stream/transcript";
import type { PendingSteer } from "../../domain/thread-stream/turn-snapshot";
import { completeReasoningItems, mergeThreadStreamItem, userDialogueWithLocalContext } from "../../domain/thread-stream/updates";
import type { StreamUpdate } from "../turns/runtime-facts";
import { patchObject } from "./patch";

interface ChatThreadStreamActiveSegment {
  readonly turnId: string | null;
  readonly items: readonly ThreadStreamItem[];
  readonly indexById: ReadonlyMap<string, number>;
  readonly indexBySourceItemId: ReadonlyMap<string, number>;
}

export interface ChatThreadStreamState {
  readonly activeSegment: ChatThreadStreamActiveSegment | null;
  readonly pendingSteers: readonly PendingSteer[];
  readonly history: ThreadTranscript;
  readonly offPageContext: readonly PromptContext[];
  readonly historyCursor: string | null;
  readonly hasPriorTurns: boolean;
  readonly reportedLogs: ReadonlySet<string>;
}

export interface ThreadStreamRollbackCandidate {
  turnId: string;
  itemId: string;
  text: string;
}

export interface LoadedHistoryPage {
  page: ThreadHistoryPage;
  historyAtStart: ThreadTranscript;
  mode: HistoryReadMode;
}

export type ThreadStreamAction =
  | { type: "thread-stream.item-added"; item: ThreadStreamItem }
  | { type: "thread-stream.system-item-added"; item: ThreadStreamItem }
  | { type: "thread-stream.deduped-log-added"; text: string; item: ThreadStreamItem }
  | { type: "thread-stream.item-upserted"; item: ThreadStreamItem }
  | { type: "thread-stream.pending-steer-added"; item: UserThreadStreamDialogueItem }
  | { type: "thread-stream.pending-steer-removed"; clientId: string }
  | { type: "thread-stream.user-message-observed"; item: UserThreadStreamDialogueItem }
  | { type: "thread-stream.reasoning-completed"; turnId: string }
  | StreamUpdate;

export function initialChatThreadStreamState(
  history = new ThreadTranscript(),
  page?: ThreadHistoryPage | null,
  hadPriorTurns = false,
  offPageContext: readonly PromptContext[] = [],
): ChatThreadStreamState {
  return {
    activeSegment: null,
    pendingSteers: [],
    ...(page ? readHistoryWithContext(history, page, history, "restore", offPageContext) : { history, offPageContext }),
    historyCursor: page?.nextCursor ?? null,
    hasPriorTurns: page ? historyHasPriorTurns(page) : hadPriorTurns,
    reportedLogs: new Set(),
  };
}

export function threadStreamItems(state: ChatThreadStreamState): readonly ThreadStreamItem[] {
  return threadTranscript(state).items;
}

export function threadStreamIsEmpty(state: ChatThreadStreamState): boolean {
  return state.history.items.length === 0 && (!state.activeSegment || state.activeSegment.items.length === 0);
}

export function threadStreamRollbackCandidate(state: ChatThreadStreamState): ThreadStreamRollbackCandidate | null {
  const turn = threadTranscript(state).latestTurn;
  if (!turn?.id) return null;
  const roles = threadStreamUserRoles(turn.items);
  const prompt = turn.items.find((_item, index) => roles[index] === "initiator");
  if (prompt?.kind !== "dialogue" || prompt.role !== "user") return null;
  return { turnId: turn.id, itemId: prompt.id, text: prompt.copyText ?? prompt.text };
}

export function threadTranscript(state: ChatThreadStreamState): ThreadTranscript {
  const segment = state.activeSegment;
  if (!segment) return state.history;
  const saved = segment.turnId && state.history.entries.find((entry) => entry.id === segment.turnId);
  return state.history.withEntry({ id: segment.turnId, items: saved ? [...saved.items, ...segment.items] : segment.items });
}

export function settleThreadStream(state: ChatThreadStreamState, history: ThreadTranscript): ChatThreadStreamState {
  return patchObject(state, { history, activeSegment: null, pendingSteers: [] });
}

export function threadStreamActiveState(
  turnId: string | null,
  items: readonly ThreadStreamItem[],
  pendingSteers: readonly UserThreadStreamDialogueItem[] = [],
) {
  return {
    activeSegment: activeSegmentFromItems(turnId, items),
    pendingSteers: turnId ? pendingSteers.filter((item) => item.turnId === turnId) : pendingSteers,
  };
}

export function acknowledgeThreadStreamPrompt(segment: ChatThreadStreamActiveSegment | null, anchorItemId: string, turnId: string) {
  const index = segment?.indexById.get(anchorItemId);
  if (!segment || index === undefined) return segment;
  return replaceActiveSegmentItem(segment, index, (item) => (item.turnId ? item : { ...item, turnId }));
}

export function mergeHistoryPage(state: ChatThreadStreamState, action: LoadedHistoryPage) {
  const { history, offPageContext } = readHistoryWithContext(
    threadTranscript(state),
    action.page,
    action.historyAtStart,
    action.mode,
    state.offPageContext,
  );
  return patchObject(state, {
    ...replaceThreadStreamContent(state, history),
    offPageContext,
    historyCursor: action.page.nextCursor,
    hasPriorTurns: state.hasPriorTurns || (action.mode !== "older" && historyHasPriorTurns(action.page)),
  });
}

export function reduceThreadStreamSlice(state: ChatThreadStreamState, action: ThreadStreamAction): ChatThreadStreamState {
  switch (action.type) {
    case "thread-stream.item-added":
    case "thread-stream.system-item-added":
      return patchObject(state, appendThreadStreamItemPatch(state, action.item));
    case "thread-stream.deduped-log-added":
      if (state.reportedLogs.has(action.text)) return state;
      return patchObject(state, {
        reportedLogs: new Set([...state.reportedLogs, action.text]),
        ...appendThreadStreamItemPatch(state, action.item),
      });
    case "thread-stream.item-upserted":
      return upsertThreadStreamItem(state, action.item);
    case "thread-stream.pending-steer-added": {
      if (!action.item.clientId) return state;
      if (state.pendingSteers.some((item) => item.clientId === action.item.clientId)) return state;
      const precedingUserIds = new Set(
        (state.activeSegment?.items ?? [])
          .filter((item): boolean => item.kind === "dialogue" && item.role === "user" && !isOptimisticUserDialogue(item))
          .map((item) => item.id),
      );
      const steer = precedingUserIds.size ? { ...action.item, precedingUserIds } : action.item;
      // Keep the link targets even if the connection drops before Codex echoes this follow-up.
      const notes = promptContext([steer], true);
      return patchObject(state, {
        pendingSteers: [...state.pendingSteers, steer],
        offPageContext: notes.length ? [...state.offPageContext, ...notes] : state.offPageContext,
      });
    }
    case "thread-stream.pending-steer-removed":
      return removePendingSteer(state, action.clientId);
    case "thread-stream.user-message-observed":
      return observeUserMessage(state, action.item);
    case "thread-stream.reasoning-completed":
      return completeReasoningInThreadStream(state, action.turnId);
    case "thread-stream.dialogue-delta-appended": {
      const current = action.dialogueKind === "assistantResponse" ? completeReasoningInThreadStream(state, action.turnId) : state;
      return updateStreamItemBySourceId(current, action.turnId, action.itemId, (item) => appendDialogueDelta(item, action));
    }
    case "thread-stream.item-text-appended":
      return updateStreamItemBySourceId(state, action.turnId, action.itemId, (item) =>
        appendTextStreamingDelta(item, action.itemId, action.turnId, action.label, action.delta, action.kind),
      );
    case "thread-stream.tool-output-appended":
      return updateStreamItemBySourceId(state, action.turnId, action.itemId, (item) =>
        appendToolOutputStreamingDelta(item, action.itemId, action.turnId, action.delta, action.fallbackLabel, { allowReasoning: true }),
      );
    case "thread-stream.item-output-appended":
      return updateStreamItemBySourceId(state, action.turnId, action.itemId, (item) => {
        if (item) {
          return item.kind === "command" || item.kind === "fileChange" ? { ...item, output: `${item.output ?? ""}${action.delta}` } : item;
        }
        return streamedItemOutputThreadStreamItem({
          id: action.itemId,
          turnId: action.turnId,
          output: action.delta,
          kind: action.kind,
          fallbackText: action.fallbackText,
        });
      });
  }
}

function replaceThreadStreamContent(state: ChatThreadStreamState, history: ThreadTranscript): Partial<ChatThreadStreamState> {
  const segment = state.activeSegment;
  if (!segment) return { history };
  const turn = history.entries.find(
    (entry) =>
      entry.id !== null &&
      (entry.id === segment.turnId ||
        (!segment.turnId && entry.items.some((item) => segment.items.some((local) => matchesOptimisticUserDialogue(local, item))))),
  );
  const activeItems: ThreadStreamItem[] = [];
  const stable = history.entries.flatMap((entry) => {
    if (entry === turn || (entry.id === null && entry.items.some((item) => segment.indexById.has(item.id)))) {
      for (const item of entry.items) activeItems.push(item);
      return [];
    }
    return [entry];
  });
  return { history: new ThreadTranscript(stable), activeSegment: activeSegmentFromItems(turn?.id ?? segment.turnId, activeItems) };
}

function removePendingSteer(state: ChatThreadStreamState, clientId: string): ChatThreadStreamState {
  const pendingSteers = state.pendingSteers.filter((item) => item.clientId !== clientId);
  const offPageContext = state.offPageContext.filter((context) => context.source !== "unconfirmed steer" || context.clientId !== clientId);
  return pendingSteers.length === state.pendingSteers.length && offPageContext.length === state.offPageContext.length
    ? state
    : patchObject(state, { pendingSteers, offPageContext });
}

function observeUserMessage(state: ChatThreadStreamState, item: UserThreadStreamDialogueItem): ChatThreadStreamState {
  const sameTurn = (candidate: ThreadStreamItem) => !candidate.turnId || !item.turnId || candidate.turnId === item.turnId;
  const displayedItems = threadStreamItems(state);
  const existing = displayedItems.find(
    (candidate): candidate is UserThreadStreamDialogueItem =>
      candidate.kind === "dialogue" && candidate.role === "user" && candidate.id === item.id,
  );
  const clientId = item.clientId ?? existing?.clientId;
  const identified = clientId ? { ...item, clientId } : item;
  const pending = clientId ? state.pendingSteers.find((candidate) => candidate.clientId === clientId && sameTurn(candidate)) : undefined;
  const local =
    existing ??
    displayedItems.find((candidate): candidate is UserThreadStreamDialogueItem => matchesOptimisticUserDialogue(candidate, identified));
  const notes = pendingPromptReferences(state.offPageContext);
  const remembered = notes.take(identified);
  const canonical = userDialogueWithLocalContext(
    remembered ? userDialogueWithLocalContext(identified, remembered) : identified,
    local,
    pending,
  );
  const next = patchObject(state, {
    offPageContext: notes.remaining(),
    pendingSteers: pending ? state.pendingSteers.filter((candidate) => candidate !== pending) : state.pendingSteers,
  });
  if (local && next.history.items.includes(local)) {
    return patchObject(next, { history: next.history.replaceItem(local, canonical) });
  }
  if (local && next.activeSegment) {
    const index = next.activeSegment.items.indexOf(local);
    const segment = replaceActiveSegmentItem(next.activeSegment, index, () => canonical);
    return patchObject(next, {
      activeSegment: segment.turnId === null && canonical.turnId ? { ...segment, turnId: canonical.turnId } : segment,
    });
  }
  return patchObject(next, appendThreadStreamItemPatch(next, canonical));
}

function appendThreadStreamItemPatch(state: ChatThreadStreamState, item: ThreadStreamItem): Partial<ChatThreadStreamState> {
  if (belongsInActiveDisplay(state.activeSegment, item)) {
    return { activeSegment: appendActiveSegmentItem(state.activeSegment, item) };
  }
  return { history: state.history.append(item) };
}

function upsertThreadStreamItem(state: ChatThreadStreamState, item: ThreadStreamItem): ChatThreadStreamState {
  if (belongsInActiveDisplay(state.activeSegment, item)) {
    return patchObject(state, { activeSegment: upsertActiveSegmentItem(state.activeSegment, item) });
  }
  return patchObject(state, { history: state.history.upsert(item) });
}

function updateStreamItemBySourceId(
  state: ChatThreadStreamState,
  turnId: string,
  sourceItemId: string,
  update: (item: ThreadStreamItem | null) => ThreadStreamItem,
): ChatThreadStreamState {
  return updateActiveSegment(state, turnId, (segment) => {
    const index = segment.indexBySourceItemId.get(sourceItemId);
    if (index !== undefined) {
      return replaceActiveSegmentItem(segment, index, update);
    }
    return appendActiveSegmentItem(segment, update(null));
  });
}

function completeReasoningInThreadStream(state: ChatThreadStreamState, turnId: string): ChatThreadStreamState {
  const segment = state.activeSegment;
  if (segment?.turnId !== turnId) return state;
  const items = completeReasoningItems(segment.items, turnId);
  return items === segment.items ? state : patchObject(state, { activeSegment: activeSegmentFromItems(turnId, items) });
}

function updateActiveSegment(
  state: ChatThreadStreamState,
  turnId: string,
  update: (segment: ChatThreadStreamActiveSegment) => ChatThreadStreamActiveSegment,
): ChatThreadStreamState {
  const activeSegment = state.activeSegment;
  if (activeSegment?.turnId && activeSegment.turnId !== turnId) return state;
  const segment = activeSegment?.turnId === turnId ? activeSegment : activeSegmentFromItems(turnId, activeSegment?.items ?? []);
  return patchObject(state, { activeSegment: update(segment) });
}

// Session rows retain their arrival position. A server row always names its
// own turn; an unacknowledged prompt cannot claim it by arrival time.
function belongsInActiveDisplay(
  segment: ChatThreadStreamActiveSegment | null,
  item: ThreadStreamItem,
): segment is ChatThreadStreamActiveSegment {
  return segment !== null && (!item.turnId || item.turnId === segment.turnId);
}

function appendActiveSegmentItem(segment: ChatThreadStreamActiveSegment, item: ThreadStreamItem): ChatThreadStreamActiveSegment {
  return activeSegmentFromItems(segment.turnId, [...segment.items, item]);
}

function upsertActiveSegmentItem(segment: ChatThreadStreamActiveSegment, item: ThreadStreamItem): ChatThreadStreamActiveSegment {
  const index = segment.indexById.get(item.id);
  if (index === undefined) return appendActiveSegmentItem(segment, item);
  return replaceActiveSegmentItem(segment, index, (previous) => mergeThreadStreamItem(previous, item));
}

function replaceActiveSegmentItem(
  segment: ChatThreadStreamActiveSegment,
  index: number,
  replacement: (item: ThreadStreamItem) => ThreadStreamItem,
): ChatThreadStreamActiveSegment {
  const previous = segment.items[index];
  if (!previous) return segment;
  const next = replacement(previous);
  if (next === previous) return segment;
  const items = [...segment.items];
  items[index] = next;
  if (next.id === previous.id && next.sourceItemId === previous.sourceItemId) {
    return { ...segment, items };
  }
  return activeSegmentFromItems(segment.turnId, items);
}

function activeSegmentFromItems(turnId: string | null, items: readonly ThreadStreamItem[]): ChatThreadStreamActiveSegment {
  const indexById = new Map<string, number>();
  const indexBySourceItemId = new Map<string, number>();
  items.forEach((item, index) => {
    indexById.set(item.id, index);
    if (item.sourceItemId) indexBySourceItemId.set(item.sourceItemId, index);
  });
  return { turnId, items, indexById, indexBySourceItemId };
}
