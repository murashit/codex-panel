import type { VaultFileReference } from "../../../../domain/input/input";

export interface DailyNoteReferenceCandidate {
  keyword: "today" | "tomorrow" | "yesterday";
  display: string;
  name: string;
  path: string;
  linktext: string;
}

export interface NoteHeadingCandidate {
  heading: string;
  linkHeading: string;
  level: number;
}

export interface NoteCandidate {
  basename: string;
  displayName: string;
  path: string;
  mtime: number;
  linktext: string;
}

export interface NoteCandidateProvider {
  candidates(): readonly NoteCandidate[];
  recentNotes(): readonly NoteCandidate[];
  headingTarget(target: string): { path: string; linktext: string; headings: NoteHeadingCandidate[] } | null;
  dailyNoteReferences(): readonly DailyNoteReferenceCandidate[];
  tags(): readonly string[];
  resolveFileReference(target: string): VaultFileReference | null;
  dispose(): void;
}
