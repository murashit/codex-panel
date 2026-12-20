import { markdownCodeSpan } from "../../domain/markdown/code";
import {
  activeNoteContextReferenceMarker,
  formatComposerContextRange,
  type SelectionContextReference,
  type SelectionContextSnapshot,
} from "./context-references";

const PREVIEW_LENGTH = 48;
const NUMBERED_PREVIEW_LENGTH = PREVIEW_LENGTH + 8;

export function selectionContextPreview(selection: SelectionContextReference): string {
  return `${activeNoteContextReferenceMarker(selection)} ${quotation(previewCharacters(selection.text))}`;
}

function previewCharacters(text: string): string[] {
  const maxCodeUnitsPerCharacter = 2;
  const prefix = text.slice(0, (NUMBERED_PREVIEW_LENGTH + 1) * maxCodeUnitsPerCharacter);
  return Array.from(prefix.replace(/\r\n|[\r\n\t\u2028\u2029]/g, " "));
}

function quotation(characters: readonly string[], length = PREVIEW_LENGTH): string {
  const preview = characters.slice(0, length).join("") + (characters.length > length ? "…" : "");
  return `"${preview}"`;
}

export function captureSelectionContext(
  reference: SelectionContextReference,
  reserved: readonly SelectionContextSnapshot[],
): SelectionContextSnapshot {
  const characters = previewCharacters(reference.text);
  const plain = quotation(characters);
  const sameText = reserved.filter((snapshot) => snapshot.reference.path === reference.path && snapshot.reference.text === reference.text);
  const existing = sameText.find((snapshot) =>
    reference.range === null
      ? snapshot.reference.range === null || snapshot.marker === `${snapshot.noteMarker} ${plain}`
      : snapshot.reference.range !== null &&
        formatComposerContextRange(snapshot.reference.range) === formatComposerContextRange(reference.range),
  );
  if (existing) return reuseSelection(existing, reference);

  const coordinates = reference.range !== null && sameText.length > 0 ? `(${formatComposerContextRange(reference.range)}) ` : "";
  const noteMarker = selectionNoteMarker(reference, reserved);
  const extended = quotation(characters, NUMBERED_PREVIEW_LENGTH);
  for (let n = 1; ; n++) {
    const quote = coordinates + (n === 1 ? plain : extended);
    const lead = n === 1 ? `${noteMarker} ` : `${noteMarker} (${String(n)}) `;
    const marker = lead + quote;
    if (reserved.every((other) => !marker.startsWith(other.marker) && !other.marker.startsWith(marker))) {
      return { reference, noteMarker, marker, promptMarker: lead + markdownCodeSpan(quote) };
    }
  }
}

function reuseSelection(existing: SelectionContextSnapshot, reference: SelectionContextReference): SelectionContextSnapshot {
  const previous = existing.reference;
  if (
    reference.range !== null ||
    (previous.range === null &&
      previous.sourceSection?.firstLine === reference.sourceSection?.firstLine &&
      previous.sourceSection?.lastLine === reference.sourceSection?.lastLine)
  )
    return existing;
  const { sourceSection: _section, ...shared } = reference;
  return { ...existing, reference: shared };
}

export function selectionContextMatches(text: string, snapshots: readonly SelectionContextSnapshot[]) {
  const matches: { snapshot: SelectionContextSnapshot; start: number; end: number }[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let next: (typeof matches)[number] | null = null;
    for (const snapshot of snapshots) {
      const start = text.indexOf(snapshot.marker, cursor);
      if (start >= 0 && (!next || start < next.start)) next = { snapshot, start, end: start + snapshot.marker.length };
    }
    if (!next) break;
    matches.push(next);
    cursor = next.end;
  }
  return matches;
}

function selectionNoteMarker(reference: SelectionContextReference, reserved: readonly SelectionContextSnapshot[]): string {
  const captured = reserved.find((snapshot) => snapshot.reference.path === reference.path);
  if (captured) return captured.noteMarker;
  const marker = activeNoteContextReferenceMarker(reference);
  if (reference.linktext.startsWith("file://") || !reserved.some((snapshot) => snapshot.noteMarker === marker)) return marker;
  return activeNoteContextReferenceMarker({ ...reference, linktext: reference.path });
}
