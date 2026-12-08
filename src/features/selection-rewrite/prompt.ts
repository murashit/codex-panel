import type { EditorPosition } from "obsidian";
import { backtickDelimiter } from "../../domain/text/markdown";

export interface SelectionRewriteInput {
  readonly filePath: string;
  readonly targetRange: {
    readonly from: EditorPosition;
    readonly to: EditorPosition;
  };
  readonly selectionOffsets: { readonly from: number; readonly to: number };
  readonly originalText: string;
  readonly noteText: string;
}

const MAX_NOTE_CONTEXT_CHARS = 20_000;

export const SELECTION_REWRITE_SERVICE_NAME = "codex-panel-rewrite-selection";

export const SELECTION_REWRITE_DEVELOPER_INSTRUCTIONS = [
  "You rewrite selected Obsidian note text.",
  "Return only JSON matching the requested schema.",
  "Do not include Markdown fences, explanations, alternatives, or comments outside JSON.",
  "The only editable target is the selected text. Use any provided note context only for consistency.",
  "Preserve Obsidian-specific syntax such as wikilinks, block ids, callouts, frontmatter-like text, and Dataview blocks unless the user's instruction explicitly asks to change them.",
].join("\n");

export function buildSelectionRewritePrompt(input: SelectionRewriteInput, instruction: string): string {
  return [
    "Rewrite the selected text according to the user's instruction.",
    "",
    "Rules:",
    "- Return a JSON object with exactly one field: replacementText.",
    "- replacementText must be the full replacement for the selected text.",
    "- Do not edit outside the selected text.",
    "- Preserve the language and style of the surrounding note unless instructed otherwise.",
    "",
    "Target:",
    `- File: ${input.filePath}`,
    `- Selection: ${positionLabel(input.targetRange.from)} to ${positionLabel(input.targetRange.to)}`,
    "- Context mode: Selection + note context",
    "",
    "User instruction:",
    instruction,
    "",
    "Selected text:",
    fenced(input.originalText),
    "",
    "Current note context:",
    fenced(selectionCenteredNoteContext(input)),
    "",
    "Reminder: use the note context only to make the selected-text replacement coherent.",
  ].join("\n");
}

function positionLabel(position: { line: number; ch: number }): string {
  return `L${String(position.line + 1)}:C${String(position.ch + 1)}`;
}

function fenced(text: string): string {
  const fence = backtickDelimiter(text, 3);
  return [`${fence}text`, text, fence].join("\n");
}

function selectionCenteredNoteContext(input: SelectionRewriteInput): string {
  const text = input.noteText;
  if (text.length <= MAX_NOTE_CONTEXT_CHARS) return text;

  // Reserve both omission markers; slide one bounded window toward the selection.
  // If the target itself is larger, show its beginning here; the full target is sent separately.
  const budget = MAX_NOTE_CONTEXT_CHARS - "…\n".length - "\n…".length;
  const { from, to } = input.selectionOffsets;
  const leadingContext = Math.max(0, Math.floor((budget - (to - from)) / 2));
  const start = Math.min(Math.max(0, from - leadingContext), text.length - budget);
  const end = start + budget;
  return `${start > 0 ? "…\n" : ""}${text.slice(start, end)}${end < text.length ? "\n…" : ""}`;
}
