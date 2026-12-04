import { diffArrays } from "diff";
import type { DiffDisplayLine } from "../../shared/ui/diff/display-lines";

export function buildSelectionDiffLines(originalText: string, replacementText: string): DiffDisplayLine[] {
  const lines = lineChanges(selectionLines(originalText), selectionLines(replacementText));
  const originalHasTrailingLineBreak = originalText.endsWith("\n");
  const replacementHasTrailingLineBreak = replacementText.endsWith("\n");
  if (originalHasTrailingLineBreak !== replacementHasTrailingLineBreak) {
    lines.push({ text: `${originalHasTrailingLineBreak ? "-" : "+"}↵`, kind: originalHasTrailingLineBreak ? "removed" : "added" });
  }
  return lines.length > 0 ? lines : [{ text: " ", kind: "context" }];
}

const MAX_SELECTION_REWRITE_EDIT_LENGTH = 400;

function selectionLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/u);
  // The preview displays a changed final line break with its own marker.
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

function lineChanges(originalLines: string[], replacementLines: string[]): DiffDisplayLine[] {
  // Empty text and a single line break have no visible content besides the marker.
  if (originalLines.length <= 1 && !originalLines[0] && replacementLines.length <= 1 && !replacementLines[0]) return [];
  const changes = diffArrays(originalLines, replacementLines, { maxEditLength: MAX_SELECTION_REWRITE_EDIT_LENGTH });
  if (!changes) return linearLineChanges(originalLines, replacementLines);

  const lines: DiffDisplayLine[] = [];
  for (const change of changes) {
    pushLines(lines, change.added ? "added" : change.removed ? "removed" : "context", change.value, 0, change.value.length);
  }
  return lines;
}

function linearLineChanges(originalLines: string[], replacementLines: string[]): DiffDisplayLine[] {
  const prefixLength = commonPrefixLength(originalLines, replacementLines);
  const suffixLength = commonSuffixLength(originalLines, replacementLines, prefixLength);
  const changes: DiffDisplayLine[] = [];

  pushLines(changes, "context", originalLines, 0, prefixLength);
  pushLines(changes, "removed", originalLines, prefixLength, originalLines.length - suffixLength);
  pushLines(changes, "added", replacementLines, prefixLength, replacementLines.length - suffixLength);
  pushLines(changes, "context", originalLines, originalLines.length - suffixLength, originalLines.length);

  return changes;
}

function commonPrefixLength(left: string[], right: string[]): number {
  let prefixLength = 0;
  while (prefixLength < left.length && prefixLength < right.length && left[prefixLength] === right[prefixLength]) {
    prefixLength += 1;
  }
  return prefixLength;
}

function commonSuffixLength(left: string[], right: string[], prefixLength: number): number {
  let suffixLength = 0;
  while (
    suffixLength < left.length - prefixLength &&
    suffixLength < right.length - prefixLength &&
    left[left.length - 1 - suffixLength] === right[right.length - 1 - suffixLength]
  ) {
    suffixLength += 1;
  }
  return suffixLength;
}

function pushLines(changes: DiffDisplayLine[], kind: "context" | "added" | "removed", lines: string[], start: number, end: number): void {
  for (let index = start; index < end; index += 1) {
    changes.push({ text: `${kind === "added" ? "+" : kind === "removed" ? "-" : " "}${lines[index] ?? ""}`, kind });
  }
}
