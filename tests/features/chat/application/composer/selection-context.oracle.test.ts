import { oracleProperty } from "@tanstack/oracles";
import type {
  SelectionContextReference,
  SelectionContextSnapshot,
} from "../../../../../src/features/chat/application/composer/context-references";
import { prepareComposerInput } from "../../../../../src/features/chat/application/composer/prepared-input";
import { captureSelectionContext, selectionContextMatches } from "../../../../../src/features/chat/application/composer/selection-context";
import { contextProvider, createInput, editorReference, readingReference } from "../../support/composer-input-fixture";
import { reading } from "./selection-context.fixture";
import { definition } from "./selection-context.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/application/composer/selection-context.ts"],
  driver(history: Parameters<typeof definition.model>[0], observe) {
    if (history === "paragraph provenance") {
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
          // There is no usable citation if the picker cannot insert the selected text.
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
          const sources = markers.map((marker) => labels.find((line) => line.startsWith("- " + marker + " -> ")));
          return {
            locations: sources.map(
              (line) => line?.match(/source range ([\d:-]+)/)?.[1] ?? line?.match(/Source section: .*?, lines ([\d–]+)/u)?.[1] ?? null,
            ),
            intact:
              sources.every((line) => line?.includes("Alpha.md")) && markers.every((marker) => metadata.includes(marker + ":\n" + excerpt)),
            order: text === markers.join("\n"),
          };
        }
        edit(second + "\n" + first);
        observe("reordered paragraphs", delivered([second, first]));
        const repeated = capture([second, first], editorReference(prefix, 19));
        observe("selecting the same paragraph again", delivered([second, first, repeated]));
        const readingMarker = capture([second, first], readingReference("reading", prefix));
        edit([second, readingMarker].join("\n"));
        observe("after capturing in Reading view", delivered([second, readingMarker]));
        const editorMarker = capture([readingMarker], editorReference(prefix, 1));
        observe("after selecting in the editor again", delivered([readingMarker, editorMarker]));

        const otherExcerpt = "section excerpt";
        const known: SelectionContextReference = {
          ...readingReference("third", otherExcerpt),
          range: null,
          selectionId: "third",
          sourceSection: { firstLine: 12, lastLine: 15 },
        };
        const earlierMarker = capture([], known);
        const sameSection = capture([earlierMarker], { ...known, selectionId: "fourth" });
        observe("Reading view reselects a known section", delivered([earlierMarker, sameSection], otherExcerpt));
        const uncertain = capture([sameSection], readingReference("unknown section", otherExcerpt));
        edit(uncertain);
        observe("Reading view selects the text without a known section", delivered([uncertain], otherExcerpt));
        const stillUncertain = capture([uncertain], readingReference("different capture", otherExcerpt));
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

    // Leave only the damaged label for the second note. It must contribute neither a file nor an excerpt.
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
        // Use the citation as it now appears in the draft. Read the file and excerpt actually delivered for it.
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
