import type { ThreadStreamItem, UserThreadStreamDialogueItem } from "./items";
import { isOptimisticUserDialogue, matchesOptimisticUserDialogue } from "./local-dialogue-ids";
import { isEquivalentTurnErrorNotice, isTerminalTurnErrorItem } from "./turn-error-notices";
import { mergeThreadStreamItem, userDialogueWithLocalContext } from "./updates";

export interface PendingSteer extends UserThreadStreamDialogueItem {
  readonly precedingUserIds?: ReadonlySet<string>;
}

export function reconcileTurnSnapshot(
  turnItems: readonly ThreadStreamItem[],
  displayItems: readonly ThreadStreamItem[],
  liveItems: readonly ThreadStreamItem[] = [],
  steers?: readonly PendingSteer[],
): readonly ThreadStreamItem[] {
  if (!turnItems.length && !liveItems.length && !steers) return displayItems;
  const terminal = turnItems.find(isTerminalTurnErrorItem);
  const identified = turnItems.some((item) => item.kind === "dialogue" && item.role === "user" && item.clientId);
  const known = new Map([...displayItems, ...liveItems].map((item) => [item.id, item]));
  const positions = new Map([...known.keys()].map((id, index) => [id, index]));
  const displayedSends = [...known.values()].filter(isOptimisticUserDialogue);
  const pending = [
    ...displayedSends,
    ...(steers ?? []).map((item) => ({ ...item, precedingUserIds: item.precedingUserIds ?? new Set<string>() })),
  ];
  const snapshotItems = steers ? withObservedUserRows(turnItems, displayItems) : turnItems;
  const displayed = new Map(displayItems.map((item) => [item.id, item]));
  const savedClientId = (id: string) => {
    const previous = known.get(id);
    if (previous?.kind === "dialogue" && previous.role === "user" && previous.clientId) return previous.clientId;
    const visible = displayed.get(id);
    return visible?.kind === "dialogue" && visible.role === "user" ? visible.clientId : undefined;
  };
  // Reserve explicit matches first: an earlier anonymous row must not take the local send
  // whose client ID is present on another row of the same snapshot.
  const users = snapshotItems.filter((item): item is UserThreadStreamDialogueItem => item.kind === "dialogue" && item.role === "user");
  const matches = new Map<string, UserThreadStreamDialogueItem>();
  for (const item of users) {
    const clientId = item.clientId ?? savedClientId(item.id);
    if (!clientId) continue;
    const local = pending.find((send) => matchesOptimisticUserDialogue(send, { ...item, clientId }));
    if (local) matches.set(item.id, local);
  }
  const reserved = new Set(matches.values());
  let localStart = 0;
  let anonymous: UserThreadStreamDialogueItem[] = [];
  const finishInterval = (end: number) => {
    matchAnonymousEchoes(
      pending.slice(localStart, end).filter((send) => !reserved.has(send)),
      anonymous,
      positions,
      matches,
    );
    anonymous = [];
  };
  for (const item of users) {
    const anchor = matches.get(item.id);
    if (anchor) {
      const index = pending.indexOf(anchor);
      finishInterval(index);
      localStart = Math.max(localStart, index + 1);
    } else if (!item.clientId && !savedClientId(item.id)) {
      anonymous.push(item);
    }
  }
  finishInterval(pending.length);

  const aliases = new Map<string, ThreadStreamItem>();
  const saved = new Map(
    snapshotItems.map((item) => {
      if (item.kind === "dialogue" && item.role === "user") {
        const clientId = item.clientId ?? savedClientId(item.id);
        const local = matches.get(item.id);
        if (local) {
          pending.splice(pending.indexOf(local), 1);
          const canonical = userDialogueWithLocalContext({ ...item, clientId: clientId ?? local.clientId ?? local.id }, local);
          aliases.set(local.id, canonical);
          return [canonical.id, canonical] as const;
        }
      }
      return [item.id, item] as const;
    }),
  );

  const visible = (items: readonly ThreadStreamItem[]) =>
    items.flatMap((item) => {
      if (terminal && (terminal.id === item.id || isEquivalentTurnErrorNotice(item, terminal))) return [];
      const canonical = aliases.get(item.id);
      // For a partial echo keep each send in place beside the messages still awaiting a server ID.
      if (canonical) return identified || pending.length > 0 ? [canonical] : [];
      return [item];
    });
  const merged = new Map<string, ThreadStreamItem>();
  for (const item of visible(displayItems)) {
    const snapshot = saved.get(item.id);
    merged.set(item.id, snapshot && snapshot !== item ? mergeThreadStreamItem(item, snapshot) : item);
  }
  for (const [id, item] of saved) if (!merged.has(id)) merged.set(id, item);

  if (!liveItems.length) return [...merged.values()];

  // The recorded prompt leads its turn even when delivered after its first output. Other shared rows anchor intervening live activity.
  const promptId = turnItems.find((item) => item.kind === "dialogue" && item.role === "user")?.id;
  const before = new Map<string, ThreadStreamItem[]>();
  let newRows: ThreadStreamItem[] = [];
  for (const item of visible(liveItems)) {
    if (merged.has(item.id)) {
      if (item.id !== promptId && newRows.length) {
        before.set(item.id, newRows);
        newRows = [];
      }
      const canonical = saved.get(item.id);
      merged.set(
        item.id,
        canonical?.kind === "dialogue" && canonical.role === "user" && item.kind === "dialogue" && item.role === "user"
          ? userDialogueWithLocalContext({ ...item, ...(canonical.clientId ? { clientId: canonical.clientId } : {}) }, canonical)
          : item,
      );
    } else newRows.push(item);
  }
  return [...[...merged.values()].flatMap((item) => [...(before.get(item.id) ?? []), item]), ...newRows];
}

// A terminal notification can omit messages already received live. Keep their order relative
// to the server IDs shared by the live stream and the terminal snapshot.
function withObservedUserRows(snapshot: readonly ThreadStreamItem[], display: readonly ThreadStreamItem[]): readonly ThreadStreamItem[] {
  const savedIds = new Set(snapshot.map((item) => item.id));
  const before = new Map<string, ThreadStreamItem[]>();
  let lastAnchor: string | undefined;
  let missing: ThreadStreamItem[] = [];
  for (const item of display) {
    if (savedIds.has(item.id)) {
      lastAnchor = item.id;
      if (missing.length) before.set(item.id, missing);
      missing = [];
    } else if (item.kind === "dialogue" && item.role === "user" && !isOptimisticUserDialogue(item)) {
      missing.push(item);
    }
  }
  if (!before.size && !missing.length) return snapshot;
  // Rows already observed after the last shared item precede rows first delivered at completion.
  return [
    ...(lastAnchor === undefined ? missing : []),
    ...snapshot.flatMap((item) => [...(before.get(item.id) ?? []), item, ...(item.id === lastAnchor ? missing : [])]),
  ];
}

// Within one turn, sends and their echoes retain their order. An echo already on screen before a
// send cannot belong to it. Move notes only for pairs shared by every longest legal alignment.
function matchAnonymousEchoes(
  sends: readonly PendingSteer[],
  echoes: readonly UserThreadStreamDialogueItem[],
  positions: ReadonlyMap<string, number>,
  matches: Map<string, UserThreadStreamDialogueItem>,
): void {
  if (!sends.length || !echoes.length) return;
  const eligible = (send: PendingSteer, echo: UserThreadStreamDialogueItem) =>
    (send.precedingUserIds
      ? !send.precedingUserIds.has(echo.id)
      : (positions.get(send.id) ?? Infinity) < (positions.get(echo.id) ?? Infinity)) &&
    (!send.turnId || !echo.turnId || send.turnId === echo.turnId) &&
    (send.copyText ?? send.text) === (echo.copyText ?? echo.text);
  const width = echoes.length + 1;
  const prefix = new Uint32Array((sends.length + 1) * width);
  for (const [i, send] of sends.entries()) {
    for (const [j, echo] of echoes.entries()) {
      const cell = i * width + j;
      prefix[cell + width + 1] = eligible(send, echo)
        ? (prefix[cell] ?? 0) + 1
        : Math.max(prefix[cell + 1] ?? 0, prefix[cell + width] ?? 0);
    }
  }
  const longest = prefix[prefix.length - 1];
  if (!longest) return;
  const pairs = new Map<number, readonly [string, UserThreadStreamDialogueItem] | null>();
  let suffix = new Uint32Array(width);
  const reverseEchoes = [...echoes.entries()].reverse();
  for (const [i, send] of [...sends.entries()].reverse()) {
    const row = new Uint32Array(width);
    for (const [j, echo] of reverseEchoes) {
      if (!eligible(send, echo)) {
        row[j] = Math.max(suffix[j] ?? 0, row[j + 1] ?? 0);
        continue;
      }
      const remaining = 1 + (suffix[j + 1] ?? 0);
      row[j] = remaining;
      const rank = prefix[i * width + j] ?? 0;
      // Every longest alignment contains exactly one pair at each rank.
      if (rank + remaining === longest) pairs.set(rank, pairs.has(rank) ? null : [echo.id, send]);
    }
    suffix = row;
  }
  for (const pair of pairs.values()) if (pair) matches.set(...pair);
}
