import { diffArrays } from "diff";
import type { DiffDisplayLine } from "../../shared/ui/diff/display-lines";

type ContentLine = DiffDisplayLine & { kind: "added" | "removed" | "context" };

export interface SelectionRewriteProposal {
  readonly originalText: string;
  readonly replacementText: string;
  readonly lines: readonly ContentLine[];
  readonly finalNewline: "added" | "removed" | null;
}

export function selectionRewriteProposal(originalText: string, replacementText: string): SelectionRewriteProposal {
  const lines = lineChanges(selectionLines(originalText), selectionLines(replacementText));
  const before = originalText.endsWith("\n");
  const after = replacementText.endsWith("\n");
  return { originalText, replacementText, lines, finalNewline: before === after ? null : after ? "added" : "removed" };
}

export function selectionDiffDisplayLines(proposal: SelectionRewriteProposal): readonly DiffDisplayLine[] {
  if (proposal.finalNewline) return [...proposal.lines, { kind: "hunk", text: `Final newline ${proposal.finalNewline}` }];
  return proposal.lines.length ? proposal.lines : [{ text: " ", kind: "context" }];
}

const MAX_SELECTION_REWRITE_EDIT_LENGTH = 400;

function selectionLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/u);
  // The preview displays a changed final line break with its own marker.
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

function lineChanges(originalLines: string[], replacementLines: string[]): ContentLine[] {
  // Empty text and a single line break have no visible content besides the marker.
  if (originalLines.length <= 1 && !originalLines[0] && replacementLines.length <= 1 && !replacementLines[0]) return [];
  const changes =
    diffArrays(originalLines, replacementLines, { maxEditLength: MAX_SELECTION_REWRITE_EDIT_LENGTH }) ??
    linearLineChanges(originalLines, replacementLines);
  return changes.flatMap(({ added, removed, value }) => {
    const kind = added ? "added" : removed ? "removed" : "context";
    const prefix = added ? "+" : removed ? "-" : " ";
    return value.map((line) => ({ kind, text: prefix + line }));
  });
}

// When the edit budget is exhausted, keep the common ends and replace the middle.
function linearLineChanges(before: string[], after: string[]) {
  const limit = Math.min(before.length, after.length);
  let start = 0;
  while (start < limit && before[start] === after[start]) start++;
  let suffix = 0;
  while (suffix < limit - start && before.at(-suffix - 1) === after.at(-suffix - 1)) suffix++;
  const end = before.length - suffix;
  return [
    { value: before.slice(0, start), added: false, removed: false },
    { value: before.slice(start, end), added: false, removed: true },
    { value: after.slice(start, after.length - suffix), added: true, removed: false },
    { value: before.slice(end), added: false, removed: false },
  ];
}
