import type { ComponentChild as UiNode } from "preact";
import {
  type DiffDisplayLine,
  type DiffLineView,
  diffLineViews,
  displayDiffLineText,
  rawDiffDisplayLines,
  unifiedDiffDisplayLines,
} from "./display-lines";

type DiffLineClass = DiffDisplayLine["kind"];

export function UnifiedDiffView({ diff, className }: { diff: string; className?: string | undefined }): UiNode {
  return <DiffLineList lines={unifiedDiffDisplayLines(diff)} className={className} />;
}

export function DiffLineList({ lines, className }: { lines: readonly DiffDisplayLine[]; className?: string | undefined }): UiNode {
  const preClassName = ["codex-panel-diff", className].filter(Boolean).join(" ");
  return (
    <pre className={preClassName}>
      {diffLineViews(lines).map((line, index) => (
        <DiffLine key={`${String(index)}:${line.kind}:${line.text}`} line={line} />
      ))}
    </pre>
  );
}

export function RawDiffView({ diff, className }: { diff: string; className?: string | undefined }): UiNode {
  return <DiffLineList lines={rawDiffDisplayLines(diff)} className={className} />;
}

function DiffLine({ line }: { line: DiffLineView }): UiNode {
  return (
    <span className={diffLineClassName(line.kind)}>
      {line.inlineParts
        ? line.inlineParts.map((part, index) => (
            <span
              key={`${String(index)}:${part.changed ? "changed" : "same"}:${part.text}`}
              className={part.changed ? diffWordClassName(line.kind) : undefined}
            >
              {part.text}
            </span>
          ))
        : displayDiffLineText(line.text, line.kind)}
    </span>
  );
}

function diffLineClassName(className: DiffLineClass): string {
  if (className === "added") return "codex-panel-diff__line codex-panel-diff__line--added";
  if (className === "context") return "codex-panel-diff__line codex-panel-diff__line--context";
  if (className === "file") return "codex-panel-diff__line codex-panel-diff__line--file";
  if (className === "hunk") return "codex-panel-diff__line codex-panel-diff__line--hunk";
  return "codex-panel-diff__line codex-panel-diff__line--removed";
}

function diffWordClassName(className: DiffLineClass): string {
  if (className === "added") return "codex-panel-diff__word codex-panel-diff__word--added";
  if (className === "removed") return "codex-panel-diff__word codex-panel-diff__word--removed";
  return "codex-panel-diff__word";
}
