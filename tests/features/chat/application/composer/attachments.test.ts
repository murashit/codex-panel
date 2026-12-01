import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { prepareComposerInput } from "../../../../../src/features/chat/application/composer/prepared-input";
import { emptyComposerInputSnapshot } from "../../support/composer-input";

describe("composer attachment input", () => {
  it("sends each linked attachment once even if the vault already resolves its wikilink", () => {
    const entry = fc.record({
      kind: fc.constantFrom("file" as const, "image" as const),
      indexed: fc.boolean(),
      copies: fc.integer({ min: 0, max: 3 }),
    });
    fc.assert(
      fc.property(fc.array(entry, { maxLength: 10 }), (entries) => {
        const saved = entries.map(({ kind, indexed, copies }, index) => {
          const name = `file-${index}`;
          const path = `Attachments/${name}.${kind === "image" ? "png" : "pdf"}`;
          const marker = kind === "image" ? `![[${path}]]` : `[[${path}]]`;
          return { name, path, kind, marker, indexed, copies };
        });
        const text = ["Compare [[Note]]", ...saved.flatMap(({ marker, copies }) => Array<string>(copies).fill(marker))].join(" ");
        const { input } = prepareComposerInput(text, { ...emptyComposerInputSnapshot(), attachments: saved }, (target) => {
          if (target === "Note") return { name: "Note", path: "Note.md" };
          return saved.find((file) => file.indexed && file.path === target) ?? null;
        });

        const linked = saved.filter(({ copies }) => copies > 0);
        const files = input.filter((item) => item.type === "fileReference").map(({ path }) => path);
        const images = input.filter((item) => item.type === "localImage").map(({ path }) => path);
        expect(files.sort()).toEqual(["Note.md", ...linked.map(({ path }) => path)].sort());
        expect(images.sort()).toEqual(
          linked
            .filter(({ kind }) => kind === "image")
            .map(({ path }) => path)
            .sort(),
        );
        expect(input[0]).toEqual({ type: "text", text });
      }),
      {
        examples: [
          [
            [
              { kind: "image", indexed: true, copies: 2 },
              { kind: "file", indexed: false, copies: 1 },
            ],
          ],
        ],
      },
    );
  });
});
