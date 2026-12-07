import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import { referencedThreadContext } from "../../../../../src/features/chat/domain/threads/reference-context";
import { panelThreadFixture } from "../../../../support/panel-thread";

function thread(overrides: Partial<Thread> = {}): Thread {
  return panelThreadFixture({
    id: "019abcde-0000-7000-8000-000000000001",
    preview: "Preview",
    name: "Referenced thread",
    ...overrides,
  });
}

describe("thread reference context", () => {
  it.each([
    { olderBytes: 8999, bothFit: true },
    { olderBytes: 9000, bothFit: false },
  ])("counts the separator between a $olderBytes-byte turn and a 9000-byte turn", ({ olderBytes, bothFit }) => {
    const turns = [olderBytes, 9000].map((bytes, index) => {
      const overhead = Buffer.byteLength(`Included turn ${index + 1}:\nUser:\n\n\n`);
      const text = String(index + 1).repeat(bytes - overhead);
      return { messages: [{ kind: "user" as const, text }] };
    });
    const context = referencedThreadContext(thread(), { turns, earlierTurnsAvailable: false });
    expect(context.includes("Included turn 1:")).toBe(bothFit);
    expect(context).toContain("Included turn 2:");
  });

  it("preserves turn order and identifies user, follow-up, assistant, and plan messages", () => {
    const context = referencedThreadContext(thread(), {
      turns: [
        {
          messages: [
            { kind: "user", text: "Initial request" },
            { kind: "assistant", text: "First answer" },
          ],
        },
        {
          messages: [
            { kind: "user", text: "Next request" },
            { kind: "plan", text: "Proposed steps" },
            { kind: "user", text: "Correction" },
          ],
        },
      ],
      earlierTurnsAvailable: false,
    });

    expect(context).toContain("Thread: 019abcde-0000-7000-8000-000000000001");
    expect(context).toContain("Included turn 1:\nUser:\nInitial request\nCodex:\nFirst answer");
    expect(context).toContain("Included turn 2:\nUser:\nNext request\nCodex plan:\nProposed steps\nUser follow-up:\nCorrection");
    expect(context.indexOf("Initial request")).toBeLessThan(context.indexOf("Next request"));
    expect(context).toContain("Omitted fetched turns due to size: 0");
  });

  const dialogueBudgetBytes = 18_000;

  it("keeps the newest complete turns within the reference budget", () => {
    // Either long turn fits with the latest turn. Including both exceeds the 18 KB dialogue budget.
    const longText = fc
      .tuple(
        fc.constantFrom("a", "é", "日", "😀"),
        fc.integer({ min: Math.floor(dialogueBudgetBytes / 2) + 1, max: Math.floor(dialogueBudgetBytes * 0.8) }),
      )
      .map(([unit, bytes]) => unit.repeat(Math.ceil(bytes / Buffer.byteLength(unit))));
    fc.assert(
      fc.property(longText, longText, (oldText, middleText) => {
        const turns = [`old-${oldText}`, `middle-${middleText}`, "new request"].map((text, index) => ({
          messages: [
            { kind: "user" as const, text },
            { kind: "assistant" as const, text: `answer ${index}` },
          ],
        }));
        const context = referencedThreadContext(thread(), { turns, earlierTurnsAvailable: true });
        expect(context).not.toContain("old-");
        expect(context).not.toContain("answer 0");
        expect(context).toContain(`User:\nmiddle-${middleText}\nCodex:\nanswer 1`);
        expect(context).toContain("User:\nnew request\nCodex:\nanswer 2");
        expect(context).toContain("Omitted fetched turns due to size: 1");
      }),
      { examples: [["日".repeat(4_000), "😀".repeat(3_000)]] },
    );
  });

  it("keeps all dialogue roles when the newest turn itself exceeds the budget", () => {
    const context = referencedThreadContext(thread(), {
      turns: [
        {
          messages: [
            { kind: "user", text: `large-user-${"u".repeat(30_000)}` },
            { kind: "assistant", text: `draft-answer-${"d".repeat(2_000)}` },
            { kind: "user", text: "corrected requirement" },
            { kind: "assistant", text: `final-answer-${"a".repeat(2_000)}` },
          ],
        },
      ],
      earlierTurnsAvailable: false,
    });

    expect(context).toContain("User:\nlarge-user-");
    expect(context).toContain("Codex:\ndraft-answer-");
    expect(context).toContain("User follow-up:\ncorrected requirement");
    expect(context).toContain("final-answer-");
    expect(context).toContain("[Turn dialogue truncated]");
    expect(context).toContain("Earlier turns not fetched: no");
  });

  it("keeps the first and latest dialogue within the byte budget when a turn has many messages", () => {
    const firstRequest = "Translate the report into Japanese, preserving the 17:00 deadline.";
    const latestAnswer = "The revised report is ready; the deadline remains 17:00.";
    const messages = Array.from({ length: 1_200 }, (_, index) => ({
      kind: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      text: `Dialogue [${String(index).padStart(4, "0")}]: ${index === 0 ? firstRequest : index === 1_199 ? latestAnswer : "内容".repeat(100)}`,
    }));
    const context = referencedThreadContext(thread(), {
      turns: [{ messages }],
      earlierTurnsAvailable: false,
    });

    const retainedDialogue = [...context.matchAll(/Dialogue \[(\d+)\]:/g)].map((match) => Number(match[1]));
    const dialogueStart = context.indexOf("Included turn 1:");
    expect(dialogueStart).toBeGreaterThanOrEqual(0);
    const dialogue = context.slice(dialogueStart);
    expect(Buffer.byteLength(dialogue, "utf8")).toBeLessThanOrEqual(dialogueBudgetBytes);
    expect(context).toContain(`Dialogue [0000]: ${firstRequest}`);
    expect(context).toContain(`Dialogue [1199]: ${latestAnswer}`);
    expect(retainedDialogue).toEqual([...new Set(retainedDialogue)].sort((left, right) => left - right));
    const omittedMessageCount = context.match(/(\d+) dialogue messages omitted from the middle/)?.[1];
    expect(omittedMessageCount).toBe(String(messages.length - retainedDialogue.length));
  });
});
