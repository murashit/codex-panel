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
  const characters = previewCharacters(reference.text);
  const first = Math.min(PREVIEW_LENGTH, characters.length);
  const sameText = reserved.filter((snapshot) => snapshot.reference.path === reference.path && snapshot.reference.text === reference.text);
  const existing = sameText.find((snapshot) =>
    reference.range === null
      ? snapshot.reference.range === null || snapshot.marker === `${snapshot.noteMarker} ${quotation(characters, first)}`
      : snapshot.reference.range !== null &&
        formatComposerContextRange(snapshot.reference.range) === formatComposerContextRange(reference.range),
  );
  if (existing) return reuseSelection(existing, reference);

  const coordinates = reference.range !== null && sameText.length > 0 ? `(${formatComposerContextRange(reference.range)}) ` : "";
  const noteMarker = selectionNoteMarker(reference, reserved);
  const variants = citationVariants(first, characters.length);
  for (;;) {
    const { size, suffix } = variants.next().value;
    const quote = coordinates + quotation(characters, size);
    const lead = `${noteMarker}${suffix} `;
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
  // A shared citation can identify either capture; only their common provenance is reliable.
  const { sourceSection: _section, ...shared } = reference;
  return { ...existing, reference: shared };
}

function* citationVariants(first: number, length: number): Generator<{ size: number; suffix: string }, never> {
  for (let size = first; size <= length; size++) yield { size, suffix: "" };
  for (let size = first - 1; size > 0; size--) yield { size, suffix: "" };
  for (let number = 2; ; number++) yield { size: first, suffix: ` (${String(number)})` };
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
