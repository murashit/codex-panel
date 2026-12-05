// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import type { EphemeralStructuredTurnRunner } from "../../../../src/app-server/services/ephemeral-structured-turn";

import { generateThreadTitleWithCodex } from "../../../../src/features/threads/app-server/thread-title-generation";

import { structuredTurnServer } from "../../../app-server/services/structured-turn-server";

describe("thread title", () => {
  it("disconnects the naming client when the caller cancels an in-flight title", async () => {
    const server = structuredTurnServer();
    const controller = new AbortController();
    const title = generateThreadTitleWithCodex(server.run, titleContext(), runtimeSettings(), controller.signal);
    await server.structuredTurnStarted;
    controller.abort();

    await expect(title).rejects.toThrow("Thread title generation cancelled.");
    expect(server.disconnect).toHaveBeenCalledOnce();
  });

  it.each([
    ["normalizes whitespace", JSON.stringify({ title: "  Codex\n Panel\tnaming  " }), "Codex Panel naming"],
    ["bounds long titles", JSON.stringify({ title: "x".repeat(80) }), "x".repeat(40)],
    ["keeps a full Unicode character at the title limit", JSON.stringify({ title: `${"x".repeat(39)}🌱!` }), `${"x".repeat(39)}🌱`],
    ["returns no title without an answer", null, null],
    ["rejects empty titles", JSON.stringify({ title: "   " }), null],
    ["rejects non-string titles", JSON.stringify({ title: 42 }), null],
    ["rejects missing titles", "{}", null],
    ["rejects raw text", "Automatic Codex Panel naming", null],
    ["rejects fenced JSON", '```json\n{"title":"Naming"}\n```', null],
    ["rejects embedded JSON", 'Title: {"title":"Naming"}', null],
  ])("%s", async (_label, text, expected) => {
    const runner: EphemeralStructuredTurnRunner = async () => text;
    await expect(generateThreadTitleWithCodex(runner, titleContext(), runtimeSettings())).resolves.toBe(expected);
  });
});

function titleContext() {
  return {
    userRequest: "Please name this.",
    assistantResponse: "Done.",
  };
}

function runtimeSettings() {
  return {
    threadNamingModel: null,
    threadNamingEffort: null,
  };
}
