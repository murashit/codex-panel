import { diffWordsWithSpace } from "diff";

const MAX_INLINE_DIFF_CHARS = 4000;
const MAX_INLINE_DIFF_EDIT_LENGTH = 500;

export interface DiffDisplayLine {
  text: string;
  kind: "added" | "removed" | "context" | "hunk";
}

type DiffLineClass = DiffDisplayLine["kind"];

interface InlineDiffPart {
  text: string;
  changed: boolean;
}

interface InlineDiff {
  added: InlineDiffPart[];
  removed: InlineDiffPart[];
}

export interface DiffLineView extends DiffDisplayLine {
  inlineParts: InlineDiffPart[] | null;
}

export function rawDiffDisplayLines(diff: string): DiffDisplayLine[] {
  return diff.split("\n").map((text) => ({ text, kind: diffLineClassFromText(text) }));
}

function diffLineClassFromText(text: string): DiffLineClass {
  if (text.startsWith("+") && !text.startsWith("+++")) return "added";
  if (text.startsWith("-") && !text.startsWith("---")) return "removed";
  if (text.startsWith("@@")) return "hunk";
  return "context";
}

export function displayDiffLineText(text: string, lineClass: DiffLineClass): string {
  const displayText = lineClass === "added" || lineClass === "removed" ? text.slice(1) : text;
  return displayText || " ";
}

export function diffLineViews(lines: readonly DiffDisplayLine[]): DiffLineView[] {
  const views: DiffLineView[] = lines.map((line) => ({ ...line, inlineParts: null }));
  let start = 0;
  while (start < views.length) {
    const firstKind = views[start]?.kind;
    if (firstKind !== "added" && firstKind !== "removed") {
      start += 1;
      continue;
    }
    let middle = start + 1;
    while (views[middle]?.kind === firstKind) middle += 1;
    const secondKind = firstKind === "added" ? "removed" : "added";
    let end = middle;
    while (views[end]?.kind === secondKind) end += 1;
    const pairCount = Math.min(middle - start, end - middle);
    for (let offset = 0; offset < pairCount; offset += 1) {
      const first = views[start + offset];
      const second = views[middle + offset];
      if (!first || !second) continue;
      const removed = firstKind === "removed" ? first : second;
      const added = firstKind === "added" ? first : second;
      const parts = inlineDiff(displayDiffLineText(removed.text, removed.kind), displayDiffLineText(added.text, added.kind));
      if (parts) {
        removed.inlineParts = parts.removed;
        added.inlineParts = parts.added;
      }
    }
    start = end;
  }
  return views;
}

function inlineDiff(removedText: string, addedText: string): InlineDiff | null {
  if (removedText.length + addedText.length > MAX_INLINE_DIFF_CHARS) return null;

  const changes = diffWordsWithSpace(removedText, addedText, {
    maxEditLength: MAX_INLINE_DIFF_EDIT_LENGTH,
  });
  if (!changes) return null;

  const removed: InlineDiffPart[] = [];
  const added: InlineDiffPart[] = [];
  for (const change of changes) {
    const changed = change.added || change.removed;
    if (!change.added) removed.push({ text: change.value, changed });
    if (!change.removed) added.push({ text: change.value, changed });
  }

  return { added, removed };
}
