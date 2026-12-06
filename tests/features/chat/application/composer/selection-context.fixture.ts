import type { SelectionContextReference } from "../../../../../src/features/chat/application/composer/context-references";

export const note = { name: "Note", path: "Note.md", linktext: "Note" };

export function reading(text: string, selectionId = "capture"): SelectionContextReference {
  return { ...note, text, selectionId, range: null };
}
