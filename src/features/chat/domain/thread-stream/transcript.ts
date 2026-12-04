import type { ThreadStreamItem } from "./items";
import { mergeThreadStreamItem } from "./updates";

export interface TranscriptEntry {
  readonly id: string | null;
  readonly items: readonly ThreadStreamItem[];
}

export interface TranscriptTurn {
  readonly id: string;
  readonly items: readonly ThreadStreamItem[];
}

// Entries preserve display position, including session notices interleaved
// with a turn. Only explicit turn membership belongs to conversation history.
// Both projections share the same immutable rows and keep empty named turns.
export class ThreadTranscript {
  #turns?: readonly TranscriptTurn[];
  #flatItems?: readonly ThreadStreamItem[];
  constructor(readonly entries: readonly TranscriptEntry[] = []) {}

  get items(): readonly ThreadStreamItem[] {
    this.#flatItems ??= this.entries.flatMap((entry) => entry.items);
    return this.#flatItems;
  }

  get turns(): readonly TranscriptTurn[] {
    this.#turns ??= this.entries.flatMap(({ id, items }) => {
      if (id === null) return [];
      return [{ id, items: items.filter((item) => item.turnId === id) }];
    });
    return this.#turns;
  }

  get latestTurn(): TranscriptTurn | undefined {
    return this.turns.at(-1);
  }

  withEntry(entry: TranscriptEntry): ThreadTranscript {
    const index = entry.id === null ? -1 : this.entries.findIndex((current) => current.id === entry.id);
    return new ThreadTranscript(index < 0 ? [...this.entries, entry] : this.entries.map((current, i) => (i === index ? entry : current)));
  }

  append(item: ThreadStreamItem): ThreadTranscript {
    const id = item.turnId ?? null;
    const existing = id ? this.entries.find((entry) => entry.id === id) : undefined;
    return this.withEntry({ id, items: [...(existing?.items ?? []), item] });
  }

  upsert(item: ThreadStreamItem): ThreadTranscript {
    const previous = this.items.find((row) => row.id === item.id);
    return previous ? this.replaceItem(previous, mergeThreadStreamItem(previous, item)) : this.append(item);
  }

  // Updates can give an unscoped optimistic row its canonical turn identity.
  replaceItem(previous: ThreadStreamItem, next: ThreadStreamItem): ThreadTranscript {
    const source = this.entries.find((entry) => entry.items.includes(previous));
    if (!source || previous === next) return this;
    const id = next.turnId ?? source.id;
    const target = id && this.entries.find((entry) => entry.id === id);
    const entries = this.entries.flatMap((entry) => {
      if (entry === target && target !== source) return [{ ...entry, items: [...entry.items, next] }];
      if (entry !== source) return [entry];
      if (target && target !== source) {
        const items = entry.items.filter((item) => item !== previous);
        return items.length || entry.id ? [{ ...entry, items }] : [];
      }
      return [{ id, items: entry.items.map((item) => (item === previous ? next : item)) }];
    });
    return new ThreadTranscript(entries);
  }
}
