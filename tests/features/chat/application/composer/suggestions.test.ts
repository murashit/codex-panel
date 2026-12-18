import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { ComposerContextReferences } from "../../../../../src/features/chat/application/composer/context-references";
import { prepareComposerInput } from "../../../../../src/features/chat/application/composer/prepared-input";
import { applyComposerSuggestionInsertion } from "../../../../../src/features/chat/application/composer/suggestion";
import { activeComposerSuggestions as activeComposerSuggestionsWithMatcher } from "../../../../../src/features/chat/application/composer/suggestions";
import { expectPresent } from "../../../../support/expect-present";
import { emptyComposerInputSnapshot } from "../../support/composer-input";
import { noteProvider } from "../../support/composer-input-fixture";
import { substringMatcher } from "./fuzzy-matcher.test-support";

type ActiveComposerSuggestionsArguments = Parameters<typeof activeComposerSuggestionsWithMatcher>;

function activeComposerSuggestions(
  beforeCursor: ActiveComposerSuggestionsArguments[0],
  notes: ActiveComposerSuggestionsArguments[1],
  skills: ActiveComposerSuggestionsArguments[2],
  options: Omit<ActiveComposerSuggestionsArguments[6], "fuzzyMatcher"> = {},
): ReturnType<typeof activeComposerSuggestionsWithMatcher> {
  return activeComposerSuggestionsWithMatcher(beforeCursor, notes, skills, [], [], null, {
    ...options,
    fuzzyMatcher: substringMatcher,
  });
}

function wikiLinkSuggestions(query: string, notes: Parameters<typeof activeComposerSuggestions>[1]) {
  return activeComposerSuggestions(`[[${query}`, notes, []);
}

function emptyComposerContextReferences(): ComposerContextReferences {
  return { activeNote: null, selection: null };
}

describe("composer suggestions", () => {
  it("replaces only the selected span and leaves surrounding text intact", () => {
    const text = fc.string({ unit: fc.constantFrom("a", " ", "\n", "あ", "😀", "[", "]"), maxLength: 30 });
    fc.assert(
      fc.property(text, text, text, text, (prefix, query, suffix, replacement) => {
        const result = applyComposerSuggestionInsertion(`${prefix}${query}${suffix}`, prefix.length + query.length, {
          display: replacement,
          detail: "",
          replacement,
          start: prefix.length,
        });
        expect(result).toEqual({ value: `${prefix}${replacement}${suffix}`, cursor: prefix.length + replacement.length });
      }),
    );
  });

  const candidates = [
    {
      basename: "Alpha",
      displayName: "Alpha",
      path: "thoughts/Alpha.md",
      mtime: 10,
      linktext: "thoughts/Alpha",
      headings: [],
      recentIndex: 1,
    },
    {
      basename: "Alpha",
      displayName: "Alpha",
      path: "projects/Alpha.md",
      mtime: 20,
      linktext: "projects/Alpha",
      headings: [],
      recentIndex: 0,
    },
    {
      basename: "Beta Note",
      displayName: "Beta Note",
      path: "topics/Beta Note.md",
      mtime: 30,
      linktext: "Beta Note",
      headings: [
        { heading: "Overview", linkHeading: "Overview", level: 1 },
        { heading: "Implementation Details", linkHeading: "Implementation Details", level: 2 },
      ],
      recentIndex: null,
    },
    {
      basename: "Projects",
      displayName: "Projects.base",
      path: "Bases/Projects.base",
      mtime: 40,
      linktext: "Bases/Projects.base",
      headings: [],
      recentIndex: null,
    },
    {
      basename: "Paper",
      displayName: "Paper.pdf",
      path: "References/Paper.pdf",
      mtime: 50,
      linktext: "References/Paper.pdf",
      headings: [],
      recentIndex: null,
    },
    {
      basename: "Diagram",
      displayName: "Diagram.png",
      path: "Assets/Diagram.png",
      mtime: 60,
      linktext: "Assets/Diagram.png",
      headings: [],
      recentIndex: 2,
    },
  ];

  const notes = noteProvider({ candidates: () => candidates });

  it("uses matching candidates and preserves host-provided linktext", () => {
    const suggestions = wikiLinkSuggestions("alp", notes);
    expect(suggestions[0]).toMatchObject({
      display: "Alpha",
      detail: "projects/Alpha.md",
      replacement: "[[projects/Alpha]]",
    });
    expect(wikiLinkSuggestions("beta", notes)[0]).toMatchObject({
      display: "Beta Note",
      replacement: "[[Beta Note]]",
    });
  });

  it("loads notes only for open wikilinks and preserves empty wikilink precedence", () => {
    const loadNotes = vi.fn(() => candidates);
    const suggest = (text: string) => activeComposerSuggestions(text, noteProvider({ candidates: loadNotes }), []);
    for (const text of ["plain text", "/pla", "@active", "#tag", "[[Alpha]]", "[[line\nbreak"]) suggest(text);
    expect(loadNotes).not.toHaveBeenCalled();
    expect(suggest("[[alp")[0]?.replacement).toBe("[[projects/Alpha]]");
    expect(loadNotes).toHaveBeenCalledOnce();
    expect(suggest("/plan [[missing")).toEqual([]);
  });

  it("uses recent files only for empty wikilink suggestions", () => {
    expect(suggestionReplacements(wikiLinkSuggestions("", notes))).toEqual([
      "[[projects/Alpha]]",
      "[[thoughts/Alpha]]",
      "[[Assets/Diagram.png]]",
    ]);
  });

  it.each([
    ["projects", "Projects", "Bases/Projects.base"],
    ["paper", "Paper", "References/Paper.pdf"],
    ["diagram", "Diagram", "Assets/Diagram.png"],
  ])("sends the vault file selected from a %s completion", (query, name, path) => {
    const suggestion = expectPresent(wikiLinkSuggestions(query, notes)[0]);
    expect(suggestion).toMatchObject({ display: path.split("/").at(-1), detail: path, replacement: `[[${path}]]` });
    const text = `Please inspect ${suggestion.replacement}`;
    const { input } = prepareComposerInput(text, emptyComposerInputSnapshot(), (target) => (target === path ? { name, path } : null));
    expect(input).toEqual([
      { type: "text", text },
      { type: "fileReference", name, path },
      {
        type: "additionalContext",
        key: "codex_panel_obsidian_context",
        kind: "untrusted",
        value: `Obsidian references for the current user input:\n- [[${path}]] -> ${path}`,
      },
    ]);
  });

  it("suggests headings inside a completed wikilink without suggesting block references", () => {
    const heading = expectPresent(activeComposerSuggestions("[[Beta Note#impl", notes, [])[0]);

    expect(suggestionReplacements(activeComposerSuggestions("[[Beta Note#", notes, []))).toEqual([
      "[[Beta Note#Overview]]",
      "[[Beta Note#Implementation Details]]",
    ]);
    expect(heading).toMatchObject({
      display: "Implementation Details",
      detail: "## topics/Beta Note.md",
      replacement: "[[Beta Note#Implementation Details]]",
    });
    expect(applyComposerSuggestionInsertion("[[Beta Note#impl]]", 16, heading)).toEqual({
      value: "[[Beta Note#Implementation Details]]",
      cursor: 36,
    });
    expect(applyComposerSuggestionInsertion("[[Beta Note#impl next", 16, heading)).toEqual({
      value: "[[Beta Note#Implementation Details]] next",
      cursor: 36,
    });
    expect(activeComposerSuggestions("[[Beta Note#^", notes, [])).toEqual([]);
  });

  it("uses one active suggestion family at a time", () => {
    expect(activeComposerSuggestions("[[bet", notes, [])[0]?.replacement).toBe("[[Beta Note]]");
    expect(activeComposerSuggestions("@sel", notes, [], { contextReferences: emptyComposerContextReferences() })).toEqual([]);
    expect(
      activeComposerSuggestions("@active", notes, [], {
        contextReferences: {
          activeNote: { name: "Beta Note", path: "topics/Beta Note.md", linktext: "Beta Note" },
          selection: null,
        },
      })[0],
    ).toMatchObject({
      display: "Active · Beta Note",
      detail: "topics/Beta Note.md",
      replacement: "[[Beta Note]]",
    });
    expect(
      activeComposerSuggestions("@active-note", notes, [], {
        contextReferences: {
          activeNote: { name: "Beta Note", path: "topics/Beta Note.md", linktext: "Beta Note" },
          selection: null,
        },
      }),
    ).toEqual([]);
    for (const selectionQuery of ["@sel", "@selection"]) {
      expect(
        activeComposerSuggestions(selectionQuery, notes, [], {
          contextReferences: {
            activeNote: null,
            selection: {
              name: "Beta Note",
              path: "topics/Beta Note.md",
              linktext: "Beta Note",
              range: { from: { line: 41, ch: 4 }, to: { line: 46, ch: 0 } },
              text: "  selected\n\ttext  ",
            },
          },
        })[0],
      ).toMatchObject({
        display: "Selection · Beta Note",
        detail: "selected text",
        replacement: '[[Beta Note]] "  selected  text  "',
        selectionContext: {
          name: "Beta Note",
          path: "topics/Beta Note.md",
          linktext: "Beta Note",
          range: { from: { line: 41, ch: 4 }, to: { line: 46, ch: 0 } },
          text: "  selected\n\ttext  ",
        },
      });
    }
    expect(activeComposerSuggestions("/pla", notes, [])[0]?.replacement).toBe("/plan");
    expect(activeComposerSuggestions("/status", notes, [])).toEqual([]);
  });

  it("honors slash command availability", () => {
    expect(activeComposerSuggestions("/", notes, [], { slashCommandAvailable: () => false })).toEqual([]);
  });

  it("bounds selection preview text before rendering it in the suggestion list", () => {
    const selectionText = `A recognizable selection excerpt. ${"x".repeat(600)}`;
    const suggestion = activeComposerSuggestions("@sel", notes, [], {
      contextReferences: {
        activeNote: null,
        selection: {
          name: "Beta Note",
          path: "topics/Beta Note.md",
          linktext: "Beta Note",
          range: { from: { line: 0, ch: 0 }, to: { line: 0, ch: selectionText.length } },
          text: selectionText,
        },
      },
    })[0];

    expect(suggestion?.detail.length).toBeLessThan(selectionText.length);
    expect(suggestion?.detail.startsWith("A recognizable selection excerpt. ")).toBe(true);
    expect(suggestion?.detail.endsWith("…")).toBe(true);
  });

  it("suggests Obsidian tags after a hash trigger", () => {
    const tags = noteProvider({ tags: () => ["project/codex", "project/obsidian", "daily-note", "web"] });

    expect(activeComposerSuggestions("#pro", tags, [])[0]).toMatchObject({
      display: "#project/codex",
      detail: "Obsidian tag",
      replacement: "#project/codex",
      appendSpaceOnInsert: true,
    });
    expect(suggestionReplacements(activeComposerSuggestions("please tag #project/o", tags, []))).toEqual(["#project/obsidian"]);
    expect(suggestionReplacements(activeComposerSuggestions("#", tags, []))).toEqual([
      "#daily-note",
      "#project/codex",
      "#project/obsidian",
      "#web",
    ]);
    expect(activeComposerSuggestions("#project/codex", tags, [])).toEqual([]);
    expect(activeComposerSuggestions("https://example.com/#pro", tags, [])).toEqual([]);
    expect(activeComposerSuggestions("[Section](#pro", tags, [])).toEqual([]);
    expect(applyComposerSuggestionInsertion("#pro", 4, expectPresent(activeComposerSuggestions("#pro", tags, [])[0]))).toEqual({
      value: "#project/codex ",
      cursor: 15,
    });
  });

  function enabledSkills() {
    return [
      {
        name: "obsidian-dataview-read",
        description: "Read Dataview results",
        path: "/vault/___/skills/obsidian-dataview-read/SKILL.md",
        scope: "repo",
        pluginId: null,
        enabled: true,
      },
    ] as const;
  }

  it.each([
    { input: "/plan $obs", available: true, expected: ["$obsidian-dataview-read"] },
    { input: "/goal set $obs", available: true, expected: ["$obsidian-dataview-read"] },
    { input: "/plan $obs", available: false, expected: [] },
    { input: "/model $obs", available: true, expected: [] },
  ])("offers skills only in available command messages ($input, available: $available)", ({ input, available, expected }) => {
    const suggestions = activeComposerSuggestions(input, notes, enabledSkills(), { slashCommandAvailable: () => available });
    expect(suggestionReplacements(suggestions)).toEqual(expected);
  });

  it("adds a trailing space for slash command and skill insertions only", () => {
    const slash = expectPresent(activeComposerSuggestions("/sta", notes, [])[0]);
    const skill = expectPresent(activeComposerSuggestions("$obs", notes, enabledSkills())[0]);
    const wikilink = expectPresent(activeComposerSuggestions("[[bet", notes, [])[0]);

    expect(slash.detail).toContain("/status");
    expect(applyComposerSuggestionInsertion("$obs", 4, skill)).toEqual({
      value: "$obsidian-dataview-read ",
      cursor: "$obsidian-dataview-read ".length,
    });
    expect(applyComposerSuggestionInsertion("/sta", 4, slash)).toEqual({ value: "/status ", cursor: 8 });
    expect(applyComposerSuggestionInsertion("/sta then", 4, slash)).toEqual({ value: "/status then", cursor: 7 });
    expect(applyComposerSuggestionInsertion("[[bet", 5, wikilink)).toEqual({ value: "[[Beta Note]]", cursor: 13 });
    expect(applyComposerSuggestionInsertion("[[bet", 5, wikilink, { activation: "tab" })).toEqual({
      value: "[[Beta Note]]",
      cursor: 11,
    });
    expect(activeComposerSuggestions("$obsidian-dataview-read", notes, enabledSkills())).toEqual([]);
  });
});

function suggestionReplacements(suggestions: readonly { replacement: string }[]): string[] {
  return suggestions.map((suggestion) => suggestion.replacement);
}
