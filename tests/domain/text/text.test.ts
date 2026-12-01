import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { splitUtf8Context, truncateUtf8 } from "../../../src/domain/text/text";

const contextText = fc.oneof(
  fc.string({ unit: "binary", maxLength: 80 }),
  fc.string({ unit: fc.constantFrom("a", " ", "\n", "あ", "😀"), maxLength: 80 }),
);

describe("UTF-8 context budgets", () => {
  it.each([
    {
      label: "paragraph",
      value: "abcd\n\ne fgh",
      maxBytes: 9,
      maxParts: 10,
      expected: ["abcd\n\n", "e fgh"],
    },
    {
      label: "newline",
      value: "alpha\nbeta",
      maxBytes: 7,
      maxParts: 10,
      expected: ["alpha\n", "beta"],
    },
    {
      label: "space",
      value: "alpha beta gamma",
      maxBytes: 10,
      maxParts: 10,
      expected: ["alpha ", "beta gamma"],
    },
    { label: "space with a part limit", value: "one two three", maxBytes: 4, maxParts: 2, expected: ["one ", "two "] },
  ])("prefers a $label boundary when splitting", ({ value, maxBytes, maxParts, expected }) => {
    const result = splitUtf8Context(value, maxBytes, maxParts);

    expect(result.parts).toEqual(expected);
  });

  it("keeps the longest complete Unicode prefix within byte and code-unit limits", () => {
    fc.assert(
      fc.property(contextText, fc.nat(120), fc.nat(80), (value, maxBytes, maxLength) => {
        const prefix = truncateUtf8(value, maxBytes, maxLength);
        expect(value.startsWith(prefix)).toBe(true);
        expect(Buffer.from(prefix).toString()).toBe(prefix);
        expect(Buffer.byteLength(prefix)).toBeLessThanOrEqual(maxBytes);
        expect(prefix.length).toBeLessThanOrEqual(maxLength);

        const next = Array.from(value.slice(prefix.length))[0];
        const longer = prefix + (next ?? "");
        const moreFits = next !== undefined && Buffer.byteLength(longer) <= maxBytes && longer.length <= maxLength;
        expect(moreFits).toBe(false);
      }),
      {
        examples: [
          ["", 10, 10],
          ["ascii", 5, 5],
          ["あい", 3, 2],
          ["A😀B", 4, 4],
          ["A😀B", 5, 4],
          ["A😀B", 6, 2],
        ],
      },
    );
  });

  it("emits whole characters until the part limit or an oversized character, and counts the bytes emitted", () => {
    fc.assert(
      fc.property(contextText, fc.nat(40), fc.nat(8), (value, maxBytes, maxParts) => {
        const { parts, includedBytes } = splitUtf8Context(value, maxBytes, maxParts);
        const prefix = parts.join("");
        expect(parts.length).toBeLessThanOrEqual(maxParts);
        for (const part of parts) {
          expect(part.length).toBeGreaterThan(0);
          expect(Buffer.from(part).toString()).toBe(part);
          expect(Buffer.byteLength(part)).toBeLessThanOrEqual(maxBytes);
        }
        expect(value.startsWith(prefix)).toBe(true);
        expect(includedBytes).toBe(Buffer.byteLength(prefix));

        const next = Array.from(value.slice(prefix.length))[0];
        const anotherPartFits = parts.length < maxParts && next !== undefined && Buffer.byteLength(next) <= maxBytes;
        expect(anotherPartFits).toBe(false);
      }),
      {
        examples: [
          ["text", 4, 0],
          ["😀😀", 3, 4],
          ["😀あ", 4, 2],
        ],
      },
    );
  });
});
