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

// Keep only context-bearing messages while paging through the same conversation.
// They decorate matching server rows without determining which turns appear.
export function promptContext(items: readonly ThreadStreamItem[]): UserThreadStreamDialogueItem[] {
  return items.filter(
    (item): item is UserThreadStreamDialogueItem =>
      item.kind === "dialogue" && item.role === "user" && Boolean(item.referencedFiles?.length || item.contextAttachments?.length),
  );
}

export function readHistoryWithContext(
  current: ThreadTranscript,
  page: ThreadHistoryPage,
  atStart: ThreadTranscript,
  mode: HistoryReadMode,
  offPage: readonly UserThreadStreamDialogueItem[],
) {
  const candidates = mode === "refresh" ? [...offPage, ...promptContext(atStart.items)] : offPage;
  const contexts = new Map(candidates.map((item) => [item.id, item]));
  const optimistic = [...contexts.values()].filter(isOptimisticUserDialogue);
  const turns = contexts.size
    ? page.turns.map((turn) => ({
        ...turn,
        items: turn.items.map((item) => {
          if (item.kind !== "dialogue" || item.role !== "user") return item;
          const prior = contexts.get(item.id);
          const local =
            prior && prior.turnId === item.turnId && (!prior.clientId || !item.clientId || prior.clientId === item.clientId)
              ? prior
              : optimistic.find((candidate) => matchesOptimisticUserDialogue(candidate, item));
          if (!local) return item;
          contexts.delete(local.id);
          return userDialogueWithLocalContext(item, local);
        }),
      }))
    : page.turns;
  return { history: reconcileHistory(current, turns, atStart, mode), offPageContext: page.nextCursor ? [...contexts.values()] : [] };
}
