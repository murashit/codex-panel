import type { ThreadStreamItem } from "./items";
import { isOptimisticUserDialogue, matchesOptimisticUserDialogue } from "./local-dialogue-ids";
import { isEquivalentTurnErrorNotice, isTerminalTurnErrorItem } from "./turn-error-notices";
import { mergeThreadStreamItem, userDialogueWithLocalContext } from "./updates";

export function reconcileTurnSnapshot(
  turnItems: readonly ThreadStreamItem[],
  displayItems: readonly ThreadStreamItem[],
  liveItems: readonly ThreadStreamItem[] = [],
): readonly ThreadStreamItem[] {
  if (!turnItems.length && !liveItems.length) return displayItems;
  const terminal = turnItems.find(isTerminalTurnErrorItem);
  // Both lists select from the current transcript. A shared ID denotes the same current row.
  const known = new Map([...displayItems, ...liveItems].map((item) => [item.id, item]));
  const localSends = [...known.values()].filter(isOptimisticUserDialogue);
  const savedClientId = (id: string) => {
    const previous = known.get(id);
    return previous?.kind === "dialogue" && previous.role === "user" ? previous.clientId : undefined;
  };
  const aliases = new Map<string, ThreadStreamItem>();
  const saved = new Map(
    turnItems.map((item) => {
      if (item.kind === "dialogue" && item.role === "user") {
        const clientId = item.clientId ?? savedClientId(item.id);
        const local = clientId && localSends.find((send) => matchesOptimisticUserDialogue(send, { ...item, clientId }));
        if (local) {
          const canonical = userDialogueWithLocalContext({ ...item, clientId }, local);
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
      return [aliases.get(item.id) ?? item];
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
