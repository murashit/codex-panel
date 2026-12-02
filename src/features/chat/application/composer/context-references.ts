import { toMarkdown } from "mdast-util-to-markdown";

interface ComposerContextPosition {
  line: number;
  ch: number;
}

export interface ComposerContextRange {
  from: ComposerContextPosition;
  to: ComposerContextPosition;
}

export interface ActiveNoteContextReference {
  name: string;
  path: string;
  linktext: string;
}

export interface SourceSection {
  firstLine: number;
  lastLine: number;
}

export type SelectionContextReference = ActiveNoteContextReference & {
  text: string;
} & ({ range: ComposerContextRange } | { range: null; selectionId: string; sourceSection?: SourceSection });

export interface SelectionContextSnapshot {
  readonly reference: SelectionContextReference;
  readonly noteMarker: string;
  readonly promptMarker: string;
  readonly marker: string;
}

export interface ComposerContextReferences {
  activeNote: ActiveNoteContextReference | null;
  selection: SelectionContextReference | null;
}

export interface ComposerSelectionEmphasis {
  setEnabled(enabled: boolean): void;
  release(): void;
}

export interface ComposerContextReferenceProvider {
  contextReferences(detail?: "source-section"): ComposerContextReferences;
  retainSelectionEmphasis(selection: SelectionContextReference): ComposerSelectionEmphasis | null;
  dispose(): void;
}

export function formatComposerContextRange(range: ComposerContextRange): string {
  return `${formatComposerContextPosition(range.from)}-${formatComposerContextPosition(range.to)}`;
}

export function activeNoteContextReferenceMarker(activeNote: ActiveNoteContextReference): string {
  return activeNote.linktext.startsWith("file://")
    ? toMarkdown({ type: "link", url: activeNote.linktext, children: [{ type: "text", value: activeNote.name }] }).trimEnd()
    : `[[${activeNote.linktext}]]`;
}

function formatComposerContextPosition(position: ComposerContextPosition): string {
  return `${String(position.line + 1)}:${String(position.ch + 1)}`;
}
