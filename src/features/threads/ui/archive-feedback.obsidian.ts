import { Notice } from "obsidian";
import type { ArchiveThreadResult } from "../workflows/thread-mutation-commands";

export function notifyArchiveExport(result: ArchiveThreadResult): void {
  if (result.exportedPath) new Notice(`Saved thread to ${result.exportedPath}.`);
}

export function archiveFailureMessage(result: Exclude<ArchiveThreadResult, { kind: "archived" }>): string {
  return result.kind === "blocked" ? "Finish or interrupt the thread before archiving it." : result.message;
}
