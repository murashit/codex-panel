import type { ThreadStreamItem, UserThreadStreamDialogueItem } from "./items";
import { isOptimisticUserDialogue, matchesOptimisticUserDialogue } from "./local-dialogue-ids";
import { ThreadTranscript, type TranscriptEntry, type TranscriptTurn } from "./transcript";
import { reconcileTurnSnapshot } from "./turn-snapshot";
import { userDialogueWithLocalContext } from "./updates";

export interface ThreadHistoryPage {
  readonly activeTurnId?: string;
  readonly turns: readonly TranscriptTurn[];
  readonly nextCursor: string | null;
}

export function historyHasPriorTurns(page: ThreadHistoryPage): boolean {
  return page.nextCursor !== null || page.turns.some((turn) => turn.id !== page.activeTurnId);
}

export type HistoryReadMode = "refresh" | "restore" | "older";

export function reconcileHistory(
  current: ThreadTranscript,
  turns: readonly TranscriptTurn[],
  atStart = current,
  mode: HistoryReadMode = "restore",
): ThreadTranscript {
  const page = turns.map((turn, index) => ({ turn, index, display: [] as ThreadStreamItem[], live: [] as ThreadStreamItem[] }));
  const byTurn = new Map(page.map((group) => [group.turn.id, group]));
  function match(entry: TranscriptEntry) {
    if (entry.id) return byTurn.get(entry.id);
    const local = entry.items.find(isOptimisticUserDialogue);
    return local && page.find(({ turn }) => turn.items.some((row) => matchesOptimisticUserDialogue(local, row)));
  }

  const originalRows = new Map(atStart.items.map((item) => [item.id, item]));
  const pending = atStart.items.filter(isOptimisticUserDialogue);
  const originalTurns = new Set(atStart.entries.map((entry) => entry.id));
  const retained: (TranscriptEntry | number)[] = [];
  const appended: TranscriptEntry[] = [];
  for (const entry of current.entries) {
    const group = match(entry);
    const prior = entry.items.filter(
      (item) => originalRows.has(item.id) || pending.some((local) => matchesOptimisticUserDialogue(local, item)),
    );
    const changed = entry.items.filter((item) => originalRows.get(item.id) !== item);
    const knownTurn = entry.id !== null && originalTurns.has(entry.id);
    const keep = mode !== "refresh" && (knownTurn || prior.length > 0);
    if (group) {
      if (keep) {
        retained.push(group.index);
        group.display.push(...prior);
      }
      group.live.push(...changed);
    } else if (keep) retained.push(entry);
    else if (changed.length || (entry.id !== null && !knownTurn)) appended.push({ id: entry.id, items: changed });
  }

  // Shared turns anchor the server's chronology among retained local entries.
  const ordered = page.map(({ turn, display, live }) => ({ id: turn.id, items: reconcileTurnSnapshot(turn.items, display, live) }));
  const entries: TranscriptEntry[] = [];
  let cursor = 0;
  let afterShared = 0;
  for (const slot of retained) {
    if (typeof slot !== "number") entries.push(slot);
    else {
      entries.push(...ordered.slice(cursor, slot + 1));
      cursor = Math.max(cursor, slot + 1);
      afterShared = entries.length;
    }
  }
  entries.splice(mode === "older" ? afterShared : entries.length, 0, ...ordered.slice(cursor));
  return new ThreadTranscript([...entries, ...appended]);
}

// Keep identities and note references in this panel while the same conversation is open.
// A partial response can omit a confirmed row even on its last page. Context never adds a visible row.
export interface PromptContext
  extends Pick<UserThreadStreamDialogueItem, "id" | "turnId" | "clientId" | "referencedFiles" | "contextAttachments"> {
  readonly source: "canonical" | "optimistic" | "unconfirmed steer";
}

export function promptContext(items: readonly ThreadStreamItem[], unconfirmedSteers = false): PromptContext[] {
  return items.flatMap((item) => {
    if (item.kind !== "dialogue" || item.role !== "user" || !(item.referencedFiles?.length || item.contextAttachments?.length)) return [];
    const { id, turnId, clientId, referencedFiles, contextAttachments } = item;
    return [
      {
        id,
        ...(turnId !== undefined && { turnId }),
        ...(clientId !== undefined && { clientId }),
        ...(referencedFiles && { referencedFiles }),
        ...(contextAttachments && { contextAttachments }),
        source: unconfirmedSteers ? "unconfirmed steer" : isOptimisticUserDialogue(item) ? "optimistic" : "canonical",
      },
    ];
  });
}

export function readHistoryWithContext(
  current: ThreadTranscript,
  page: ThreadHistoryPage,
  atStart: ThreadTranscript,
  mode: HistoryReadMode,
  offPage: readonly PromptContext[],
) {
  const candidates = mode === "refresh" ? [...offPage, ...promptContext(atStart.items)] : offPage;
  const notes = pendingPromptReferences(candidates);
  const turns = candidates.length ? page.turns.map((turn) => ({ ...turn, items: turn.items.map(notes.restore) })) : page.turns;
  return {
    history: reconcileHistory(current, turns, atStart, mode),
    offPageContext: notes.remaining(),
  };
}

// A history page or a live user item can supply the first canonical echo.
// A completion summary contains no user items.
export function pendingPromptReferences(candidates: readonly PromptContext[]) {
  const contexts = new Map(candidates.map((item) => [item.id, item]));
  const byClientId = new Map(
    [...contexts.values()].filter((context) => context.source !== "canonical").map((context) => [context.clientId ?? context.id, context]),
  );
  function take(item: UserThreadStreamDialogueItem) {
    const prior = contexts.get(item.id);
    const byClient = item.clientId ? byClientId.get(item.clientId) : undefined;
    const local =
      prior &&
      prior.source !== "unconfirmed steer" &&
      prior.turnId === item.turnId &&
      (!prior.clientId || !item.clientId || prior.clientId === item.clientId)
        ? prior
        : byClient && (byClient.turnId === item.turnId || (byClient.source === "optimistic" && (!byClient.turnId || !item.turnId)))
          ? byClient
          : undefined;
    if (!local) return undefined;
    contexts.delete(local.id);
    if (byClient && byClient.turnId === item.turnId) contexts.delete(byClient.id);
    byClientId.delete(local.clientId ?? local.id);
    return local;
  }
  return {
    take,
    restore: (item: ThreadStreamItem) => {
      if (item.kind !== "dialogue" || item.role !== "user") return item;
      const local = take(item);
      return local ? userDialogueWithLocalContext(item, local) : item;
    },
    remaining: () => (contexts.size === candidates.length ? candidates : [...contexts.values()]),
  };
}
