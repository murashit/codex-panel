import type { ThreadStreamDialogueItem } from "../items";

export function normalizeProposedPlanMarkdown(text: string): string {
  return text
    .replace(/^\s*<proposed_plan>\s*\n?/i, "")
    .replace(/\n?\s*<\/proposed_plan>\s*$/i, "")
    .trim();
}

export function dialogueDisplayText(item: ThreadStreamDialogueItem): string {
  return item.dialogueKind === "proposedPlan" && item.dialogueState === "streaming" ? normalizeProposedPlanMarkdown(item.text) : item.text;
}
