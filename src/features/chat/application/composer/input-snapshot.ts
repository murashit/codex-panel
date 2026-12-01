import type { SkillMetadata } from "../../../../domain/runtime/catalog";
import type { ThreadCommandTarget } from "../slash-commands/arguments";
import type { ComposerAttachment } from "./attachments";
import type { ActiveNoteContextReference, SelectionContextSnapshot } from "./context-references";

export interface ComposerInputSnapshot {
  readonly availableSkills: readonly SkillMetadata[];
  readonly attachedActiveNote: ActiveNoteContextReference | null;
  readonly activeNoteSnapshots: readonly ActiveNoteContextReference[];
  readonly selectionSnapshots: readonly SelectionContextSnapshot[];
  readonly attachments: readonly ComposerAttachment[];
  readonly threadCommandTarget?: ThreadCommandTarget;
}
