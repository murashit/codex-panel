import {
  ACTIVE_FILE_REFERENCE_NAME,
  type CodexInput,
  codexTextInputWithReferences,
  type RequestAdditionalContext,
  type SkillReference,
  type VaultFileReference,
} from "../../../../domain/input/input";
import type { SkillMetadata } from "../../../../domain/runtime/catalog";
import { type MarkdownCodeRange, markdownCodeRangeContainsOffset, markdownCodeRanges } from "../../domain/markdown/code";
import { codexInputWithComposerAttachments } from "./attachments";
import {
  type ActiveNoteContextReference,
  activeNoteContextReferenceMarker,
  formatComposerContextRange,
  type SelectionContextSnapshot,
} from "./context-references";
import type { ComposerInputSnapshot } from "./input-snapshot";
import type { NoteCandidateProvider } from "./note-context";
import { selectionContextMatches } from "./selection-context";

export interface PreparedInput {
  text: string;
  input: CodexInput;
}

interface ParsedWikiLink {
  raw: string;
  target: string;
}

const OBSIDIAN_CONTEXT_ADDITIONAL_CONTEXT_KEY = "codex_panel_obsidian_context";
const WIKILINK_PATTERN = /\[\[([^\]\n]+?)\]\]/g;
const SKILL_REFERENCE_PATTERN = /(^|[\s([{])\$([^\s\])}.,;!?]{1,120})(?=$|[\s\])}.,;!?])/g;

function parsedWikiLinks(text: string, codeRanges: readonly MarkdownCodeRange[]): ParsedWikiLink[] {
  const links: ParsedWikiLink[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(WIKILINK_PATTERN)) {
    if (markdownCodeRangeContainsOffset(codeRanges, match.index)) continue;
    const raw = match[1]?.trim();
    if (!raw) continue;
    const [destination] = raw.split("|", 1);
    const link = destination?.trim() ?? "";
    const boundary = link.search(/[#^]/);
    const target = boundary < 0 ? link : link.slice(0, boundary).trimEnd();
    const key = boundary < 0 ? target : target + link.slice(boundary);
    if (!target || seen.has(key)) continue;
    seen.add(key);
    links.push({ raw, target });
  }
  return links;
}

export function prepareComposerInput(
  text: string,
  snapshot: ComposerInputSnapshot,
  resolveFileReference: NoteCandidateProvider["resolveFileReference"],
): PreparedInput {
  const { selectionSnapshots: snapshots, availableSkills: skills, attachedActiveNote } = snapshot;
  const matches = selectionContextMatches(text, snapshots);
  let masked = "";
  let end = 0;
  for (const match of matches) {
    masked += text.slice(end, match.start) + "x".repeat(match.end - match.start);
    end = match.end;
  }
  masked += text.slice(end);
  const codeRanges = markdownCodeRanges(masked);
  const activeMatches = matches.filter((match) => !markdownCodeRangeContainsOffset(codeRanges, match.start));
  const referenced = new Set(activeMatches.map((match) => match.snapshot.marker));
  const selections = snapshots.filter((snapshot) => referenced.has(snapshot.marker));
  const files = new Map<string, VaultFileReference>();
  const links = new Map<string, string>();
  const activeNoteSnapshots = snapshot.activeNoteSnapshots.filter((note) => text.includes(activeNoteContextReferenceMarker(note)));

  for (const link of parsedWikiLinks(masked, codeRanges)) {
    const fileReference = activeNoteFileReferenceForLink(link, activeNoteSnapshots) ?? resolveFileReference(link.target);
    if (fileReference && !files.has(fileReference.path)) {
      files.set(fileReference.path, fileReference);
      links.set(fileReference.path, `[[${link.raw}]]`);
    }
  }

  for (const reference of activeNoteSnapshots) {
    if (!reference.linktext.startsWith("file://") || files.has(reference.path)) continue;
    const marker = activeNoteContextReferenceMarker(reference);
    let index = masked.indexOf(marker);
    while (index >= 0 && markdownCodeRangeContainsOffset(codeRanges, index)) index = masked.indexOf(marker, index + marker.length);
    if (index < 0) continue;
    files.set(reference.path, reference);
    links.set(reference.path, marker);
  }

  for (const { reference, noteMarker } of selections) {
    if (!files.has(reference.path)) files.set(reference.path, reference);
    if (links.get(reference.path) === noteMarker) links.delete(reference.path);
  }

  const fileReferences = [...files.values()];
  if (attachedActiveNote) fileReferences.push({ name: ACTIVE_FILE_REFERENCE_NAME, path: attachedActiveNote.path });

  let sentText = "";
  let cursor = 0;
  for (const match of activeMatches) {
    sentText += literalTextAroundQuotes(text, cursor, match.start, codeRanges) + match.snapshot.promptMarker;
    cursor = match.end;
  }
  sentText += activeMatches.length > 0 ? literalTextAroundQuotes(text, cursor, text.length, codeRanges) : text;
  const input = codexTextInputWithReferences(
    sentText,
    fileReferences,
    referencedSkills(masked, codeRanges, skills),
    additionalContext(links, selections, attachedActiveNote),
  );
  return { text: sentText, input: codexInputWithComposerAttachments(sentText, input, snapshot.attachments) };
}

function literalTextAroundQuotes(text: string, start: number, end: number, codeRanges: readonly MarkdownCodeRange[]): string {
  let result = "";
  for (let index = start; index < end; index += 1) {
    if (text.charAt(index) === "`" && !markdownCodeRangeContainsOffset(codeRanges, index)) {
      let before = index;
      while (text.charAt(before - 1) === "\\") before -= 1;
      if ((index - before) % 2 === 0) result += "\\";
    }
    result += text.charAt(index);
  }
  return result;
}

function activeNoteFileReferenceForLink(link: ParsedWikiLink, snapshots: readonly ActiveNoteContextReference[]): VaultFileReference | null {
  const snapshot = snapshots.find((item) => link.raw === item.linktext && link.target === item.linktext);
  return snapshot ? { name: snapshot.name, path: snapshot.path } : null;
}

function additionalContext(
  links: ReadonlyMap<string, string>,
  selections: readonly SelectionContextSnapshot[],
  activeNote: ActiveNoteContextReference | null,
): RequestAdditionalContext[] {
  if (!links.size && !selections.length && !activeNote) return [];
  const lines = ["Obsidian references for the current user input:"];
  for (const [path, marker] of links) lines.push(`- ${marker} -> ${path}`);
  for (const { marker, reference } of selections) {
    if (reference.range === null && reference.sourceSection) {
      const { firstLine, lastLine } = reference.sourceSection;
      lines.push(`- ${marker} -> Source section: ${reference.path}, lines ${String(firstLine)}–${String(lastLine)}`);
    } else {
      const source = reference.range
        ? `(source range ${formatComposerContextRange(reference.range)}) (inline excerpt below)`
        : "(viewed note context, not verified excerpt provenance or an edit location; inline excerpt below)";
      lines.push(`- ${marker} -> ${reference.path} ${source}`);
    }
  }
  if (activeNote) lines.push(`- ${ACTIVE_FILE_REFERENCE_NAME} -> ${activeNote.path}`);
  if (selections.length) {
    lines.push("", "Inline excerpts:", selections.map(({ marker, reference }) => `${marker}:\n${reference.text}`).join("\n\n"));
  }
  return [{ key: OBSIDIAN_CONTEXT_ADDITIONAL_CONTEXT_KEY, kind: "untrusted", value: lines.join("\n") }];
}

function referencedSkills(text: string, codeRanges: readonly MarkdownCodeRange[], skills: readonly SkillMetadata[]): SkillReference[] {
  const byName = new Map<string, SkillMetadata>();
  for (const skill of skills) {
    const name = skill.name.toLowerCase();
    if (skill.enabled && !byName.has(name)) byName.set(name, skill);
  }
  const byPath = new Map<string, SkillReference>();
  for (const match of text.matchAll(SKILL_REFERENCE_PATTERN)) {
    if (markdownCodeRangeContainsOffset(codeRanges, match.index + (match[1]?.length ?? 0))) continue;
    const skill = byName.get(match[2]?.toLowerCase() ?? "");
    if (skill && !byPath.has(skill.path)) byPath.set(skill.path, skill);
  }
  return [...byPath.values()];
}
