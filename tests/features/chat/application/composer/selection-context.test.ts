import * as fc from "fast-check";
import { fromMarkdown } from "mdast-util-from-markdown";
import { visit } from "unist-util-visit";
import { describe, expect, it } from "vitest";
import type {
  SelectionContextReference,
  SelectionContextSnapshot,
} from "../../../../../src/features/chat/application/composer/context-references";
import { prepareComposerInput } from "../../../../../src/features/chat/application/composer/prepared-input";
import {
  captureSelectionContext,
  selectionContextMatches,
  selectionContextPreview,
} from "../../../../../src/features/chat/application/composer/selection-context";
import { emptyComposerInputSnapshot } from "../../support/composer-input";

const note = { name: "Note", path: "Note.md", linktext: "Note" };
function reading(text: string, selectionId = "capture"): SelectionContextReference {
  return { ...note, text, selectionId, range: null };
}
function editor(text: string, line: number): SelectionContextReference {
  return { ...note, text, range: { from: { line, ch: 0 }, to: { line, ch: text.length } } };
}

describe("selection quotation labels", () => {
  it("lengthens only the newly confirmed preview without looking for the differing character", () => {
    const prefix = "x".repeat(60);
    const first = captureSelectionContext(reading(`${prefix}A`), []);
    const second = captureSelectionContext(reading(`${prefix}B`, "second"), [first]);
    expect(first.marker).toBe(`[[Note]] "${"x".repeat(48)}…"`);
    expect(second.marker).toBe(`[[Note]] "${"x".repeat(49)}…"`);
    expect(first.reference.text).toBe(`${prefix}A`);
    expect(second.reference.text).toBe(`${prefix}B`);
    expect(captureSelectionContext(reading(`${prefix}A`, "fresh"), [first, second])).toBe(first);
  });

  it("keeps exact source ranges while adding coordinates only to a later same-text source citation", () => {
    const first = captureSelectionContext(editor("same text", 1), []);
    const second = captureSelectionContext(editor("same text", 19), [first]);
    expect(first.marker).toBe('[[Note]] "same text"');
    expect(first.reference.range).toEqual({ from: { line: 1, ch: 0 }, to: { line: 1, ch: 9 } });
    expect(second.marker).toBe('[[Note]] (20:1-20:10) "same text"');
    expect(captureSelectionContext(editor("same text", 19), [first, second])).toBe(second);
    expect(captureSelectionContext(reading("same text"), [first, second]).marker).toBe(first.marker);
    const fromReading = captureSelectionContext(reading("same text"), []);
    expect(captureSelectionContext(editor("same text", 19), [fromReading]).marker).toBe('[[Note]] (20:1-20:10) "same text"');
  });

  it("keeps a surviving editor coordinate citation separate from an identical Reading excerpt", () => {
    const plain = captureSelectionContext(editor("Platform closed", 0), []);
    const located = captureSelectionContext(editor("Platform closed", 19), [plain]);
    const current = captureSelectionContext(
      { ...reading("Platform closed"), range: null, selectionId: "news", sourceSection: { firstLine: 90, lastLine: 90 } },
      [located],
    );
    expect(current.marker).toBe('[[Note]] "Platform closed"');
    const sent = prepareComposerInput(
      `${located.marker} ${current.marker}`,
      { ...emptyComposerInputSnapshot(), selectionSnapshots: [located, current] },
      () => null,
    );
    const context = sent.input.find((item) => item.type === "additionalContext")?.value;
    expect(context).toContain('[[Note]] (20:1-20:16) "Platform closed" -> Note.md (source range 20:1-20:16)');
    expect(context).toContain("Source section: Note.md, lines 90–90");
  });

  it("prettifies whitespace without escaping content or merging different original texts", () => {
    const newline = captureSelectionContext(reading("a\nb"), []);
    const space = captureSelectionContext(reading("a b"), [newline]);
    const literal = captureSelectionContext(reading("a\\nb"), [newline, space]);
    expect(newline.marker).toBe('[[Note]] "a b"');
    expect(space.marker).toBe('[[Note]] "a …"');
    expect(literal.marker).toBe('[[Note]] "a\\nb"');
    expect(newline.reference.text).toBe("a\nb");
    expect(space.reference.text).toBe("a b");
    expect(selectionContextPreview(reading('  "tab"\t '))).toBe('[[Note]] "  "tab"  "');
    expect(selectionContextPreview(reading("a\r\nb\rc\nd\te"))).toBe('[[Note]] "a b c d e"');
    expect(selectionContextPreview(reading("`code` & <tag> ~~deleted~~ ==highlight== |"))).toBe(
      '[[Note]] "`code` & <tag> ~~deleted~~ ==highlight== |"',
    );
  });

  it("recovers the right excerpts after rearranging citations and ignores damaged labels", () => {
    const suffix = fc.string({ unit: fc.constantFrom('"', "a", " ", "\n", "\t", "…", "😀"), maxLength: 8 });
    fc.assert(
      fc.property(fc.constantFrom("foo", "x".repeat(60)), fc.uniqueArray(suffix, { minLength: 2, maxLength: 6 }), (prefix, endings) => {
        const snapshots: SelectionContextSnapshot[] = [];
        for (const ending of endings) snapshots.push(captureSelectionContext(reading(prefix + ending), snapshots));
        const reversed = [...snapshots].reverse();
        const draft = reversed.map(({ marker }) => `${marker}\n${marker.slice(0, -1)}`).join("\n");
        expect(selectionContextMatches(draft, snapshots).map(({ snapshot }) => snapshot.reference.text)).toEqual(
          endings.map((ending) => prefix + ending).reverse(),
        );
      }),
      {
        examples: [
          ["foo", ["", '"bar']],
          ["foo", ['"bar', ""]],
        ],
      },
    );
  });

  it.each(["home/Note.md", "Note.md"])("keeps the same-named note at %s linked to its own path across later quotations", (path) => {
    const first = captureSelectionContext({ ...reading("First agenda"), path: "work/Note.md" }, []);
    const other = { ...reading("Weekend plans"), path };
    const second = captureSelectionContext(other, [first]);
    const third = captureSelectionContext({ ...other, text: "Sunday lunch" }, [second]);
    expect(first.marker).toBe('[[Note]] "First agenda"');
    expect(second.marker).toBe(`[[${path}]] "Weekend plans"`);
    expect(third.marker).toBe(`[[${path}]] "Sunday lunch"`);
    const prepared = prepareComposerInput(
      `[[${path}]] ${second.marker} ${first.marker}`,
      { ...emptyComposerInputSnapshot(), selectionSnapshots: [first, second] },
      () => ({ path: other.path, name: other.name }),
    );
    expect(
      prepared.input
        .filter((item) => item.type === "fileReference")
        .map((item) => item.path)
        .sort(),
    ).toEqual([path, "work/Note.md"]);
    const context = prepared.input.find((item) => item.type === "additionalContext");
    expect(context?.value.split(` -> ${path}`).slice(1)).toHaveLength(1);
    expect(context?.value).toContain(`${first.marker} -> work/Note.md`);
    expect(context?.value).toContain(`${second.marker} -> ${path}`);
  });

  it("ignores an external quotation whose number has no matching captured excerpt", () => {
    const external = { ...reading("x\n"), path: "/outside/Note.md", linktext: "file:///outside/Note.md" };
    const first = captureSelectionContext(external, []);
    const second = captureSelectionContext({ ...external, text: "x\t" }, [first]);
    const third = captureSelectionContext({ ...external, text: "x " }, [first, second]);
    const fourth = captureSelectionContext({ ...external, text: "x\r" }, [first, second, third]);
    const snapshots = [first, second, third, fourth];
    const link = "[Note](file:///outside/Note.md)";
    expect(third.marker).toBe(`${link} (2) "x "`);
    expect(fourth.marker).toBe(`${link} (3) "x "`);
    const edited = fourth.marker.replace("(3)", "(4)");
    expect(selectionContextMatches(edited, snapshots)).toEqual([]);
  });

  it("does not split surrogate pairs or confuse a literal terminal ellipsis with truncation", () => {
    expect(selectionContextPreview(reading("😀".repeat(49)))).toBe(`[[Note]] "${"😀".repeat(48)}…"`);
    const first = captureSelectionContext(reading(`${"x".repeat(48)}tail`), []);
    const literal = captureSelectionContext(reading(`${"x".repeat(48)}…`), [first]);
    expect(literal.marker).toBe(`[[Note]] "${"x".repeat(47)}…"`);
    expect(literal.reference.text).toBe(`${"x".repeat(48)}…`);
  });

  it("does not parse preview text as new references, skills, or code syntax", () => {
    const snapshot = captureSelectionContext(reading("[[Hidden]] $hidden ` ``` <tag>"), []);
    const text = `Unclosed \` before ${snapshot.marker}\nUse [[Visible]] $visible`;
    const prepared = prepareComposerInput(
      text,
      {
        ...emptyComposerInputSnapshot(),
        availableSkills: [
          { name: "hidden", path: "/hidden", description: "hidden", enabled: true, scope: "user", pluginId: null },
          { name: "visible", path: "/visible", description: "visible", enabled: true, scope: "user", pluginId: null },
        ],
        selectionSnapshots: [snapshot],
      },
      (target) => ({ name: target, path: `${target}.md` }),
    );
    expect(prepared.input.filter((item) => item.type === "fileReference")).toEqual([
      { type: "fileReference", name: "Visible", path: "Visible.md" },
      { type: "fileReference", name: "Note", path: "Note.md" },
    ]);
    expect(prepared.input.filter((item) => item.type === "skill")).toEqual([{ type: "skill", name: "visible", path: "/visible" }]);
    expect(prepared.text).toBe('Unclosed \\` before [[Note]] ```` "[[Hidden]] $hidden ` ``` <tag>" ````\nUse [[Visible]] $visible');
    const code: string[] = [];
    const html: string[] = [];
    visit(fromMarkdown(prepared.text), (node) => {
      if (node.type === "inlineCode") code.push(node.value);
      if (node.type === "html") html.push(node.value);
    });
    expect(code).toEqual(['"[[Hidden]] $hidden ` ``` <tag>"']);
    expect(html).toEqual([]);
    expect(prepared.input.find((item) => item.type === "additionalContext")).toMatchObject({
      kind: "untrusted",
      value: expect.stringContaining("[[Hidden]] $hidden ` ``` <tag>"),
    });
  });

  it.each([
    { input: "Use `valid` and ", expected: "Use `valid` and " },
    { input: "Use \\`literal and ", expected: "Use \\`literal and " },
    { input: "Use \\\\`literal and ", expected: "Use \\\\\\`literal and " },
  ])("preserves existing code and literal backticks around quotations ($input)", ({ input, expected }) => {
    const snapshot = captureSelectionContext(reading("selected"), []);
    const prepared = prepareComposerInput(
      input + snapshot.marker,
      { ...emptyComposerInputSnapshot(), selectionSnapshots: [snapshot] },
      () => null,
    );
    expect(prepared.text).toBe(`${expected}[[Note]] \`"selected"\``);
  });

  it("does not repair ordinary user Markdown when no quotation is attached", () => {
    const text = "Unclosed ` before <tag> $value";
    const prepared = prepareComposerInput(text, emptyComposerInputSnapshot(), () => null);
    expect(prepared.text).toBe(text);
  });

  it.each(["    ", "`", "```text\n"])("keeps quotations inside surrounding Markdown code opaque (%s)", (prefix) => {
    const snapshot = captureSelectionContext(reading("selected"), []);
    const suffix = prefix === "`" ? "`" : prefix.startsWith("```") ? "\n```" : "";
    const text = prefix + snapshot.marker + suffix;
    const prepared = prepareComposerInput(text, { ...emptyComposerInputSnapshot(), selectionSnapshots: [snapshot] }, () => null);
    expect(prepared.input).toEqual([{ type: "text", text }]);
  });

  it("keeps a fenced quotation literal after an earlier selection attachment", () => {
    const plainPrefix = fc.string({ unit: fc.constantFrom("a", "あ", "😀"), maxLength: 80 });
    fc.assert(
      fc.property(plainPrefix, (prefix) => {
        const visible = captureSelectionContext(reading("visible excerpt"), []);
        const hidden = captureSelectionContext({ ...reading("hidden excerpt"), name: "Hidden", path: "Hidden.md", linktext: "Hidden" }, [
          visible,
        ]);
        const fencedBlock = `\`\`\`text\n${hidden.marker}\n\`\`\``;
        const prepared = prepareComposerInput(
          `${prefix}${visible.marker}\n\n${fencedBlock}`,
          { ...emptyComposerInputSnapshot(), selectionSnapshots: [visible, hidden] },
          () => null,
        );
        expect(prepared.input.find((item) => item.type === "text")?.text).toContain(fencedBlock);
        expect(prepared.input.filter((item) => item.type === "fileReference")).toEqual([
          { type: "fileReference", name: "Note", path: "Note.md" },
        ]);
        const context = prepared.input.find((item) => item.type === "additionalContext");
        expect(context?.value).toContain("visible excerpt");
        expect(context?.value).not.toContain("hidden excerpt");
      }),
      { examples: [["Please compare "]] },
    );
  });
});
