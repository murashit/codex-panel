// @vitest-environment jsdom
/**
 * Reordering excerpts must preserve their sources. Equal text alone cannot identify a paragraph.
 *
 * ```ts
 * prepareComposerInput(draft, snapshot, resolveFile) // → swapped editor excerpts cite their original ranges in the new order
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { Plugin } from "obsidian";
import { vi } from "vitest";
import type {
  SelectionContextReference,
  SelectionContextSnapshot,
} from "../../../../../src/features/chat/application/composer/context-references";
import { prepareComposerInput } from "../../../../../src/features/chat/application/composer/prepared-input";
import { captureSelectionContext, selectionContextMatches } from "../../../../../src/features/chat/application/composer/selection-context";
import { registerReadingSourceSections } from "../../../../../src/features/chat/host/obsidian/reading-source-section.obsidian";
import { installObsidianDomShims } from "../../../../support/dom";
import {
  readingFixture,
  selectNodeText,
  setupVaultComposerContextReferenceProvider,
} from "../../host/obsidian/vault-composer-context-reference-provider.fixture";
import { contextProvider, createInput, editorReference, readingReference } from "../../support/composer-input-fixture";
import { reading } from "./selection-context.fixture";
import { definition } from "./selection-context.model";

installObsidianDomShims();
setupVaultComposerContextReferenceProvider();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/domain/input/input.ts#codexTextInputWithReferences",
    "src/features/chat/application/composer/selection-context.ts",
    "src/features/chat/domain/markdown/code.ts#markdownCodeSpan",
    "src/features/chat/host/obsidian/reading-source-section.obsidian.ts",
  ],
  driver(history: Parameters<typeof definition.model>[0], observe) {
    if (history === "paragraph provenance") {
      const { app, provider, root } = readingFixture();
      const prefix = "same text";
      let selection: SelectionContextReference = editorReference(prefix, 1);
      const { input, edit, insertFirstSuggestion, prepareInput, dispose } = createInput({
        contextReferenceProvider: contextProvider(() => ({ activeNote: null, selection })),
      });
      function capture(before: string[], next: SelectionContextReference) {
        selection = next;
        try {
          edit([...before, "@selection"].join("\n"));
          insertFirstSuggestion();
          return input.draft.split("\n").at(-1) ?? "";
        } catch {
          return "";
        }
      }
      try {
        const first = capture([], selection);
        const second = capture([first], editorReference(prefix, 19));
        function delivered(markers: string[], excerpt = prefix) {
          const sent = prepareInput(input.draft).input;
          const text = sent.find((item) => item.type === "text")?.text.replaceAll("`", "") ?? "";
          const metadata = sent.find((item) => item.type === "additionalContext")?.value ?? "";
          const labels = metadata.split("\n");
          const sources = markers.map((marker) => labels.find((line) => line.startsWith(`- ${marker} -> `)));
          return {
            locations: sources.map(
              (line) => line?.match(/source range ([\d:-]+)/)?.[1] ?? line?.match(/Source section: .*?, lines ([\d–]+)/u)?.[1] ?? null,
            ),
            intact:
              sources.every((line) => line?.includes("Alpha.md")) && markers.every((marker) => metadata.includes(`${marker}:\n${excerpt}`)),
            order: text === markers.join("\n"),
          };
        }
        edit(`${second}\n${first}`);
        observe("reordered paragraphs", delivered([second, first]));
        const repeated = capture([second, first], editorReference(prefix, 19));
        observe("selecting the same paragraph again", delivered([second, first, repeated]));
        const readingMarker = capture([second, first], readingReference("reading", prefix));
        edit([second, readingMarker].join("\n"));
        observe("after capturing in Reading view", delivered([second, readingMarker]));
        const editorMarker = capture([readingMarker], editorReference(prefix, 1));
        observe("after selecting in the editor again", delivered([readingMarker, editorMarker]));

        const otherExcerpt = "section excerpt";
        const plugin = new (class extends Plugin {})(app, {} as never);
        const register = vi.spyOn(plugin, "registerMarkdownPostProcessor");
        registerReadingSourceSections(plugin);
        const paragraph = root.appendChild(document.createElement("p"));
        paragraph.textContent = otherExcerpt;
        const unregistered = root.appendChild(document.createElement("p"));
        unregistered.textContent = otherExcerpt;
        void register.mock.calls[0]?.[0](paragraph, {
          docId: "reading",
          sourcePath: "Alpha.md",
          frontmatter: null,
          addChild: vi.fn(),
          getSectionInfo: () => ({ text: "", lineStart: 11, lineEnd: 14 }),
        });
        function selectParagraph(before: string[], target: HTMLElement) {
          root.dispatchEvent(new Event("pointerdown", { bubbles: true }));
          selectNodeText(target);
          root.dispatchEvent(new Event("pointerup", { bubbles: true }));
          const selected = provider.contextReferences("source-section").selection;
          if (!selected) throw new Error("Expected selected paragraph");
          return capture(before, selected);
        }
        const earlierMarker = selectParagraph([], paragraph);
        const sameSection = selectParagraph([earlierMarker], paragraph);
        observe("Reading view reselects a known section", delivered([earlierMarker, sameSection], otherExcerpt));
        const uncertain = selectParagraph([sameSection], unregistered);
        edit(uncertain);
        observe("Reading view selects the text without a known section", delivered([uncertain], otherExcerpt));
        const stillUncertain = selectParagraph([uncertain], unregistered);
        observe("Reading view repeats an unlocated selection", delivered([uncertain, stillUncertain], otherExcerpt));
      } finally {
        dispose();
      }
      return;
    }
    const { prefix, endings } = history;
    const snapshots: SelectionContextSnapshot[] = [];
    for (const ending of endings) snapshots.push(captureSelectionContext(reading(prefix + ending), snapshots));
    snapshots.push(captureSelectionContext({ ...reading(prefix + endings[0]), path: "Other/Note.md" }, snapshots));
    const reversed = [...snapshots].reverse();
    const draft = reversed.map(({ marker }) => `${marker}\n${marker.slice(0, -1)}`).join("\n");

    const message = reversed.map(({ marker }, index) => (index === 0 ? marker.slice(0, -1) : marker)).join("\n");
    const prepare = (text: string) =>
      prepareComposerInput(
        text,
        { attachments: [], selectionSnapshots: snapshots, attachedActiveNote: null, activeNoteSnapshots: [], availableSkills: [] },
        () => null,
      ).input;
    const prepared = prepare(message);
    const context = prepared.find((item) => item.type === "additionalContext")?.value ?? "";
    observe("selected sources in sent message", {
      paths: prepared.flatMap((item) => (item.type === "fileReference" ? [item.path] : [])),
      excerpts: reversed
        .filter(({ marker, reference }) => context.includes(`${marker}:\n${reference.text}`))
        .map(({ reference }) => ({ path: reference.path, text: reference.text })),
    });
    observe(
      "matches",
      selectionContextMatches(draft, snapshots).map(({ start, end }) => {
        const marker = draft.slice(start, end);
        const input = prepare(marker);
        const file = input.find((item) => item.type === "fileReference");
        const excerpt = input.find((item) => item.type === "additionalContext" && item.kind === "untrusted");
        const heading = `${marker}:\n`;
        const body = excerpt?.type === "additionalContext" ? excerpt.value : "";
        const position = body.lastIndexOf(heading);
        return { path: file?.path, text: position < 0 ? null : body.slice(position + heading.length) };
      }),
    );
  },
});
