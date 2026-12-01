import { markdownCodeSpan } from "../../domain/markdown/code";
import {
  activeNoteContextReferenceMarker,
  formatComposerContextRange,
  type SelectionContextReference,
  type SelectionContextSnapshot,
} from "./context-references";

const PREVIEW_LENGTH = 48;

export function selectionContextPreview(selection: SelectionContextReference, length = PREVIEW_LENGTH): string {
  return `${activeNoteContextReferenceMarker(selection)} ${quotation(previewCharacters(selection.text), length)}`;
}

function previewCharacters(text: string): string[] {
  return Array.from(text.replace(/\r\n|[\r\n\t\u2028\u2029]/g, " "));
}

function quotation(characters: readonly string[], length: number): string {
  const preview = characters.slice(0, length).join("") + (characters.length > length ? "…" : "");
  return `"${preview}"`;
}

export function captureSelectionContext(
  reference: SelectionContextReference,
  reserved: readonly SelectionContextSnapshot[],
): SelectionContextSnapshot {
  const sameText = reserved.filter((snapshot) => snapshot.reference.path === reference.path && snapshot.reference.text === reference.text);
  const existing = sameText.find(
    (snapshot) =>
      reference.range === null ||
      (snapshot.reference.range !== null &&
        formatComposerContextRange(snapshot.reference.range) === formatComposerContextRange(reference.range)),
  );
  if (existing) return existing;

  const coordinates = reference.range !== null && sameText.length > 0 ? `(${formatComposerContextRange(reference.range)}) ` : "";
  const occupied = reserved.map((snapshot) => snapshot.marker);
  const available = (marker: string): boolean => !occupied.some((other) => marker.startsWith(other) || other.startsWith(marker));
  const characters = previewCharacters(reference.text);
  const first = Math.min(PREVIEW_LENGTH, characters.length);
  function candidate(noteMarker: string, size: number, label = noteMarker): SelectionContextSnapshot | null {
    const quote = coordinates + quotation(characters, size);
    const lead = `${label} `;
    const marker = lead + quote;
    return available(marker) ? { reference, noteMarker, marker, promptMarker: lead + markdownCodeSpan(quote) } : null;
  }
  for (const linktext of selectionLinktexts(reference)) {
    const noteMarker = activeNoteContextReferenceMarker({ ...reference, linktext });
    for (let size = first; size <= characters.length; size += 1) {
      const snapshot = candidate(noteMarker, size);
      if (snapshot) return snapshot;
    }
    for (let size = first - 1; size > 0; size -= 1) {
      const snapshot = candidate(noteMarker, size);
      if (snapshot) return snapshot;
    }
  }
  // File URLs have no alternate link spelling. Give colliding excerpts distinct labels.
  const noteMarker = activeNoteContextReferenceMarker(reference);
  for (let number = 2; ; number += 1) {
    const snapshot = candidate(noteMarker, first, `(selection ${String(number)} from ${noteMarker})`);
    if (snapshot) return snapshot;
  }
}

export function selectionContextMatches(text: string, snapshots: readonly SelectionContextSnapshot[]) {
  const matches: { snapshot: SelectionContextSnapshot; start: number; end: number }[] = [];
  const ordered = [...snapshots].sort((a, b) => b.marker.length - a.marker.length);
  let cursor = 0;
  while (cursor < text.length) {
    let next: (typeof matches)[number] | null = null;
    for (const snapshot of ordered) {
      const start = text.indexOf(snapshot.marker, cursor);
      if (start >= 0 && (!next || start < next.start)) next = { snapshot, start, end: start + snapshot.marker.length };
    }
    if (!next) break;
    matches.push(next);
    cursor = next.end;
  }
  let masked = "";
  cursor = 0;
  for (const match of matches) {
    masked += text.slice(cursor, match.start) + "x".repeat(match.end - match.start);
    cursor = match.end;
  }
  masked += text.slice(cursor);
  return { matches, masked };
}

function selectionLinktexts(reference: SelectionContextReference): Set<string> {
  return new Set(
    reference.linktext.startsWith("file://")
      ? [reference.linktext]
      : [reference.linktext, reference.path.replace(/\.md$/i, ""), reference.path],
  );
}
