import type { ThreadStreamFileChange, ThreadStreamItem, UserThreadStreamDialogueItem } from "./items";

export function userDialogueWithLocalContext(
  item: UserThreadStreamDialogueItem,
  ...sources: (Pick<UserThreadStreamDialogueItem, "referencedFiles" | "contextAttachments"> | undefined)[]
): UserThreadStreamDialogueItem {
  let { contextAttachments, referencedFiles } = item;
  for (const source of sources) {
    contextAttachments ??= source?.contextAttachments;
    referencedFiles ??= source?.referencedFiles;
  }
  if (contextAttachments === item.contextAttachments && referencedFiles === item.referencedFiles) return item;
  return {
    ...item,
    ...(contextAttachments ? { contextAttachments } : {}),
    ...(referencedFiles ? { referencedFiles } : {}),
  };
}

export function mergeThreadStreamItem(previous: ThreadStreamItem, next: ThreadStreamItem): ThreadStreamItem {
  return Object.assign({}, previous, next, {
    output: mergeOutput(previous, next),
    changes: mergeChanges(previous, next),
  });
}

function mergeOutput(previous: ThreadStreamItem, next: ThreadStreamItem): string | undefined {
  const previousOutput = "output" in previous ? previous.output : undefined;
  const nextOutput = "output" in next ? next.output : undefined;
  return nextOutput || previousOutput;
}

function mergeChanges(previous: ThreadStreamItem, next: ThreadStreamItem): readonly ThreadStreamFileChange[] | undefined {
  const previousChanges = previous.kind === "fileChange" ? previous.changes : undefined;
  const nextChanges = next.kind === "fileChange" ? next.changes : undefined;
  return nextChanges && nextChanges.length > 0 ? nextChanges : previousChanges;
}

export function completeReasoningItems(items: readonly ThreadStreamItem[], turnId: string): readonly ThreadStreamItem[] {
  let completed: ThreadStreamItem[] | undefined;
  items.forEach((item, index) => {
    if (item.kind !== "reasoning" || item.turnId !== turnId) return;
    if (item.executionState === "completed" && item.statusLabel === "Completed") return;
    completed ??= [...items];
    completed[index] = { ...item, statusLabel: "Completed", executionState: "completed" };
  });
  return completed ?? items;
}
