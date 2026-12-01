import type { ComposerInputSnapshot } from "../../../../src/features/chat/application/composer/input-snapshot";

export function emptyComposerInputSnapshot(): ComposerInputSnapshot {
  return {
    availableSkills: [],
    attachedActiveNote: null,
    activeNoteSnapshots: [],
    selectionSnapshots: [],
    attachments: [],
  };
}
