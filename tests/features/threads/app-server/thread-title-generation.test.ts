// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { generateThreadTitleWithCodex } from "../../../../src/features/threads/app-server/thread-title-generation";

import { structuredTurnServer } from "../../../app-server/services/structured-turn-server";

describe("thread title", () => {
  const context = Object.freeze({ userRequest: "Please name this.", assistantResponse: "Done." });
  const settings = Object.freeze({ threadNamingModel: null, threadNamingEffort: null });

  it("disconnects the naming client when the caller cancels an in-flight title", async () => {
    const server = structuredTurnServer();
    const controller = new AbortController();
    const title = generateThreadTitleWithCodex(server.run, context, settings, controller.signal);
    await server.structuredTurnStarted;
    controller.abort();

    await expect(title).rejects.toThrow("Thread title generation cancelled.");
    expect(server.disconnect).toHaveBeenCalledOnce();
  });

  const titleLimit = 40;
  const unicodeTitle = `${"x".repeat(titleLimit - 1)}🌱`;
  it.each([
    ["normalizes whitespace", JSON.stringify({ title: "  Codex\n Panel\tnaming  " }), "Codex Panel naming"],
    ["keeps a full Unicode character at the title limit", JSON.stringify({ title: `${unicodeTitle}!` }), unicodeTitle],
    ["returns no title without an answer", null, null],
    ["rejects empty titles", JSON.stringify({ title: "   " }), null],
    ["rejects non-string titles", JSON.stringify({ title: 42 }), null],
    ["rejects missing titles", "{}", null],
    ["rejects raw text", "Automatic Codex Panel naming", null],
    ["rejects fenced JSON", '```json\n{"title":"Naming"}\n```', null],
    ["rejects embedded JSON", 'Title: {"title":"Naming"}', null],
  ])("%s", async (_label, text, expected) => {
    await expect(generateThreadTitleWithCodex(async () => text, context, settings)).resolves.toBe(expected);
  });
});
