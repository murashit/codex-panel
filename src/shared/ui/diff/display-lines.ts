import { diffWordsWithSpace, parsePatch, type StructuredPatch } from "diff";

const MAX_INLINE_DIFF_CHARS = 4000;
const MAX_INLINE_DIFF_EDIT_LENGTH = 500;

export interface DiffDisplayLine {
  text: string;
  kind: "added" | "removed" | "context" | "hunk" | "file";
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

export function unifiedDiffDisplayLines(diff: string): DiffDisplayLine[] {
  const patches = parsedGitPatches(diff);
  if (!patches) return rawDiffDisplayLines(diff);

  const displayLines: DiffDisplayLine[] = [];
  let inFileHeader = false;
  let patchIndex = 0;
  let hunkIndex = 0;
  let remainingHunkLines = 0;
  for (const line of diff.split("\n")) {
    if (remainingHunkLines > 0) {
      displayLines.push({ text: line, kind: line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "context" });
      remainingHunkLines -= 1;
      continue;
    }
    if (line.startsWith("diff --git ")) {
      const file = displayFilePath(patches[patchIndex]);
      patchIndex += 1;
      hunkIndex = 0;
      displayLines.push(file ? { text: file, kind: "file" } : { text: line, kind: "context" });
      inFileHeader = Boolean(file);
      continue;
    }
    if (line.startsWith("@@")) {
      inFileHeader = false;
      if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line)) {
        remainingHunkLines = patches[patchIndex - 1]?.hunks[hunkIndex]?.lines.length ?? 0;
        hunkIndex += 1;
      }
    }
    if (inFileHeader && (line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ "))) continue;
    displayLines.push({ text: line, kind: diffLineClassFromText(line) });
  }
  return displayLines;
}

export function rawDiffDisplayLines(diff: string): DiffDisplayLine[] {
  return diff.split("\n").map((text) => ({ text, kind: diffLineClassFromText(text) }));
}

function diffLineClassFromText(text: string): Exclude<DiffLineClass, "file"> {
  if (text.startsWith("+") && !text.startsWith("+++")) return "added";
  if (text.startsWith("-") && !text.startsWith("---")) return "removed";
  if (text.startsWith("@@")) return "hunk";
  return "context";
}

export function displayDiffLineText(text: string, lineClass: DiffLineClass): string {
  const displayText = lineClass === "added" || lineClass === "removed" ? text.slice(1) : text;
  return displayText || " ";
}

function parsedGitPatches(diff: string): readonly StructuredPatch[] | null {
  try {
    const patches = parsePatch(diff).filter((patch) => patch.isGit === true);
    return patches.length > 0 ? patches : null;
  } catch {
    return null;
  }
}

function displayFilePath(patch: StructuredPatch | undefined): string | null {
  if (!patch) return null;
  const fileName = patch.newFileName && patch.newFileName !== "/dev/null" ? patch.newFileName : patch.oldFileName;
  if (!fileName || fileName === "/dev/null") return null;
  return fileName.replace(/^[ab]\//, "");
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
