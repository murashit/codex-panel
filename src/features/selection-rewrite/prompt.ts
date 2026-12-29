import type { EditorPosition } from "obsidian";
import { toMarkdown } from "mdast-util-to-markdown";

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
  const {
    noteText,
    selectionOffsets: { from, to },
  } = input;
  const half = MAX_NOTE_CONTEXT_CHARS / 2;
  let start = Math.max(0, from - Math.max(half, MAX_NOTE_CONTEXT_CHARS - (noteText.length - to)));
  let end = Math.min(noteText.length, to + Math.max(half, MAX_NOTE_CONTEXT_CHARS - from));
  if (splitsCharacter(noteText, start)) start++;
  if (splitsCharacter(noteText, end)) end--;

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
    "",
    "User instruction:",
    instruction,
    "",
    ...(start < from
      ? [start > 0 ? "Before selection (earlier text omitted):" : "Before selection:", fenced(noteText.slice(start, from)), ""]
      : []),
    "Selected text:",
    fenced(input.originalText),
    ...(to < end
      ? ["", end < noteText.length ? "After selection (later text omitted):" : "After selection:", fenced(noteText.slice(to, end))]
      : []),
  ].join("\n");
}

function positionLabel(position: { line: number; ch: number }): string {
  return `L${String(position.line + 1)}:C${String(position.ch + 1)}`;
}

function fenced(text: string): string {
  return toMarkdown({ type: "code", lang: "text", value: text }).trimEnd();
}

function splitsCharacter(text: string, offset: number): boolean {
  return (text.codePointAt(offset - 1) ?? 0) > 0xffff || (text[offset - 1] === "\r" && text[offset] === "\n");
}
