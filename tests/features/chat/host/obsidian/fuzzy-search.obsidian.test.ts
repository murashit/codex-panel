import * as obsidian from "obsidian";
import { afterEach, expect, it, vi } from "vitest";

import type { NoteCandidate } from "../../../../../src/features/chat/application/composer/note-context";
import { activeComposerSuggestions } from "../../../../../src/features/chat/application/composer/suggestions";
import { obsidianFuzzyMatcher } from "../../../../../src/features/chat/host/obsidian/fuzzy-search.obsidian";

import { noteProvider } from "../../support/composer-input-fixture";

afterEach(() => vi.restoreAllMocks());

it("ranks note suggestions by best matching name or path score, then recency, name and path", () => {
  const scores = new Map([
    ["Name winner", 0],
    ["older", -20],
    ["notes/Another.md", 0],
    ["Path winner", -30],
    ["notes/Path winner.md", -5],
    ["Negative match", -10],
  ]);
  vi.spyOn(obsidian, "prepareFuzzySearch").mockImplementation((query) => (text) => {
    const score = query === "host query" ? scores.get(text) : undefined;
    return score === undefined ? null : { score, matches: [] };
  });
  const notes = Object.freeze([
    note("Unmatched"),
    note("Negative match"),
    note("Path winner"),
    note("Name winner", "older", 1),
    note("Another", "notes/Another.md", 5),
    note("Name winner", "z", 5),
    note("Name winner", "a", 5),
  ]);

  const suggestions = activeComposerSuggestions("[[host query", noteProvider({ candidates: () => notes }), [], [], [], null, {
    fuzzyMatcher: obsidianFuzzyMatcher,
  });

  expect(suggestions.map((suggestion) => suggestion.replacement)).toEqual([
    "[[notes/Another.md]]",
    "[[a]]",
    "[[z]]",
    "[[older]]",
    "[[notes/Path winner.md]]",
    "[[notes/Negative match.md]]",
  ]);
});

function note(name: string, path = `notes/${name}.md`, mtime = 100): NoteCandidate {
  return { basename: name, displayName: name, path, linktext: path, mtime, headings: [], recentIndex: null };
}
