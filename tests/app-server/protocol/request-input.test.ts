import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { appServerTurnInputFromCodexInput } from "../../../src/app-server/protocol/request-input";
import { type CodexInput, codexTextInputWithAttachments, codexTextInputWithReferences } from "../../../src/domain/input/input";

const ADDITIONAL_CONTEXT_MAX_PARTS = 8;
const PANEL_SUBMISSION_ID = "local-user-1-seed-1-1";

function context(key: string, value: string) {
  return { type: "additionalContext", key, kind: "untrusted", value } as const satisfies CodexInput[number];
}

function sources(length: number) {
  return Array.from({ length }, (_, index) => context(`source-${String(index)}`, `value-${String(index)}`));
}

describe("app-server request input", () => {
  it("replaces text input while preserving non-text attachments", () => {
    const input: CodexInput = [
      { type: "text", text: "visible request" },
      { type: "fileReference", name: "Note", path: "Note.md" },
      { type: "additionalContext", key: "codex_panel_obsidian_context", kind: "untrusted", value: "- [[Note]] -> Note.md" },
    ];

    expect(codexTextInputWithAttachments("rewritten prompt", input)).toEqual([
      { type: "text", text: "rewritten prompt" },
      { type: "fileReference", name: "Note", path: "Note.md" },
      { type: "additionalContext", key: "codex_panel_obsidian_context", kind: "untrusted", value: "- [[Note]] -> Note.md" },
    ]);
  });

  it("serializes supported attachments without persisting panel-only references", () => {
    const input = codexTextInputWithReferences(
      "Use [[Note]]",
      [{ name: "Note", path: "Note.md" }],
      [{ name: "Review", path: ".codex/skills/review/SKILL.md" }],
      [{ key: "context", kind: "untrusted", value: "reference" }],
    );
    input.push({ type: "image", url: "https://example.com/image.png", detail: "high" }, { type: "localImage", path: "/vault/image.png" });
    const prepared = appServerTurnInputFromCodexInput(input, PANEL_SUBMISSION_ID);
    expect(prepared.additionalContext).toEqual({
      [`codex_panel.${PANEL_SUBMISSION_ID}.00.context.part_01_of_01`]: {
        kind: "untrusted",
        value: "Codex Panel context part 1/1.\nSource: context\n\nreference",
      },
    });
    expect(prepared.input.at(-1)).not.toHaveProperty("detail");
    expect(prepared.input).toEqual([
      { type: "text", text: "Use [[Note]]", text_elements: [] },
      { type: "skill", name: "Review", path: ".codex/skills/review/SKILL.md" },
      { type: "image", url: "https://example.com/image.png", detail: "high" },
      { type: "localImage", path: "/vault/image.png" },
    ]);
  });

  it.each([
    { language: "English", answer: "answer ".repeat(230) },
    { language: "Japanese", answer: "回答内容です。".repeat(76) },
  ])("retains the latest exchange across long $language paragraphs", ({ answer }) => {
    const value = Array.from(
      { length: 10 },
      (_, i) => `Included turn ${String(i + 1)}:\nUser:\nQuestion\nCodex:\n${answer}${String(i)}`,
    ).join("\n\n");
    const { additionalContext } = appServerTurnInputFromCodexInput([context("reference", value)], PANEL_SUBMISSION_ID);
    const body = Object.values(additionalContext)
      .map(({ value }) => value.slice(value.indexOf("\n\n") + 2))
      .join("");
    expect(body).toBe(value);
  });

  it("shares the part budget in source order and preserves each UTF-8 prefix with explicit truncation", () => {
    const source = fc
      .tuple(fc.constantFrom("x", "段落🌿\n", "a b\n\n"), fc.integer({ min: 1, max: 4_000 }))
      .map(([unit, length]) => unit.repeat(length));
    const long = Array.from({ length: 2_000 }, (_, index) => `段落[${index}]: 本文です。🌿\n`).join("");
    const notice = "\n\n[Context truncated by Codex Panel: remaining content omitted.]";
    fc.assert(
      fc.property(fc.array(source, { minLength: 1, maxLength: ADDITIONAL_CONTEXT_MAX_PARTS }), (inputs) => {
        const contexts = inputs.map((value, index) => context(`source-${String(index)}`, value));
        const prepared = appServerTurnInputFromCodexInput([{ type: "text", text: "compare" }, ...contexts], PANEL_SUBMISSION_ID);
        expect(prepared.input).toEqual([{ type: "text", text: "compare", text_elements: [] }]);
        const entries = Object.entries(prepared.additionalContext);
        expect(entries.length).toBeLessThanOrEqual(ADDITIONAL_CONTEXT_MAX_PARTS);
        const keys = entries.map(([key]) => key);
        expect(keys).toEqual([...keys].sort());
        const truncatedSources: string[] = [];
        for (const context of contexts) {
          const parts = entries.filter(([key]) => key.includes(`.${context.key}.`));
          expect(parts.length).toBeGreaterThan(0);
          expect(parts.length).toBeLessThanOrEqual(truncatedSources.length ? 1 : ADDITIONAL_CONTEXT_MAX_PARTS);

          const serialized = parts
            .map(([, entry]) => {
              expect(entry.kind).toBe("untrusted");
              expect(Buffer.byteLength(entry.value)).toBeLessThan(4_000);
              const body = entry.value.slice(entry.value.indexOf("\n\n") + 2);
              expect(body.length).toBeGreaterThan(0);
              expect(Buffer.byteLength(body)).toBeLessThanOrEqual(2_800);
              expect(Buffer.from(body, "utf8").toString("utf8")).toBe(body);
              return body;
            })
            .join("");
          const truncated = serialized.endsWith(notice);
          const prefix = truncated ? serialized.slice(0, -notice.length) : serialized;
          expect(prefix.length).toBeGreaterThan(0);
          expect(prefix).toBe(context.value.slice(0, prefix.length));
          expect(truncated).toBe(prefix.length < context.value.length);
          if (truncated) truncatedSources.push(context.value);
        }
        expect(truncatedSources.every((value) => Buffer.byteLength(value) > 2_800)).toBe(true);
        expect(entries.length).toBeGreaterThanOrEqual(truncatedSources.length ? ADDITIONAL_CONTEXT_MAX_PARTS : contexts.length);
      }),
      {
        examples: [[[long]], [[long, "short"]], [["short", long]], [[long, long]]],
      },
    );
  });

  it("namespaces identical explicit context by submission", () => {
    const input: CodexInput = [{ type: "text", text: "read it" }, context("same", "same")];
    const first = Object.keys(appServerTurnInputFromCodexInput(input, "first").additionalContext);
    const second = Object.keys(appServerTurnInputFromCodexInput(input, "second").additionalContext);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first).not.toContain(second[0]);
  });

  it("accepts eight explicit context sources and ignores empty sources without spending the budget", () => {
    const contexts = sources(ADDITIONAL_CONTEXT_MAX_PARTS);
    const prepared = appServerTurnInputFromCodexInput(
      [{ type: "text", text: "compare them" }, context("", "ignored empty key"), context("empty-value", ""), ...contexts],
      "local-user",
    );
    const entries = Object.entries(prepared.additionalContext);

    expect(entries).toHaveLength(ADDITIONAL_CONTEXT_MAX_PARTS);
    expect(entries.map(([, entry]) => entry.value)).toEqual(
      contexts.map(({ key, value }) => `Codex Panel context part 1/1.\nSource: ${key}\n\n${value}`),
    );
  });

  it("rejects nine explicit context sources", () => {
    const contexts = sources(ADDITIONAL_CONTEXT_MAX_PARTS + 1);
    expect(() => appServerTurnInputFromCodexInput(contexts, "local-user")).toThrowError(
      `Too many additional context sources (${String(ADDITIONAL_CONTEXT_MAX_PARTS + 1)}).`,
    );
  });
});
