import { describe, expect, it } from "vitest";
import type { ModelMetadata, ReasoningEffort } from "../../../../../src/domain/runtime/catalog";
import type { RuntimePermissionProfileSummary } from "../../../../../src/domain/runtime/permissions";
import type { Thread } from "../../../../../src/domain/threads/model";
import type { SlashCommandName } from "../../../../../src/features/chat/application/slash-commands/catalog";
import { activeSlashCommandSuggestions } from "../../../../../src/features/chat/application/slash-commands/suggestions";
import { modelMetadataFixture } from "../../../../support/model-metadata";
import { panelThreadFixture } from "../../../../support/panel-thread";

function suggestions(
  beforeCursor: string,
  options: {
    threads?: readonly Thread[];
    models?: readonly ModelMetadata[];
    currentModel?: string | null;
    activeThreadId?: string | null;
    permissionProfiles?: readonly RuntimePermissionProfileSummary[];
    available?: (command: SlashCommandName) => boolean;
  } = {},
) {
  return (
    activeSlashCommandSuggestions(beforeCursor, {
      threads: options.threads ?? [],
      models: options.models ?? [],
      currentModel: options.currentModel ?? null,
      activeThreadId: options.activeThreadId ?? null,
      permissionProfiles: options.permissionProfiles ?? [],
      available: options.available ?? (() => true),
    }) ?? []
  );
}

function replacements(items: ReturnType<typeof suggestions>): string[] {
  return items.map((item) => item.replacement);
}

function thread(overrides: Partial<Thread> = {}): Thread {
  return panelThreadFixture({
    id: "019abcde-0000-7000-8000-000000000001",
    preview: "Preview",
    ...overrides,
  });
}

function model(name: string, efforts: ReasoningEffort[], overrides: Partial<ModelMetadata> = {}): ModelMetadata {
  return modelMetadataFixture(name, {
    description: `${name} description`,
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort, description: "" })),
    defaultReasoningEffort: efforts[0] ?? "medium",
    inputModalities: ["text"],
    isDefault: false,
    ...overrides,
  });
}

describe("activeSlashCommandSuggestions", () => {
  it("keeps the first eight available commands in insertion order", () => {
    expect(replacements(suggestions("/", { available: (name) => name !== "clear" }))).toEqual([
      "/resume",
      "/reconnect",
      "/refer",
      "/web",
      "/fork",
      "/btw",
      "/rollback",
      "/compact",
    ]);
  });

  it("replaces only the current argument and stops on long or finished queries", () => {
    const query = "a".repeat(120);
    const name = `${query}bc`;
    const options = { models: [model(name, ["low"])] };
    expect(suggestions(`/model  ${query}`, options)).toMatchObject([{ start: 8, replacement: name }]);
    expect(suggestions(`/model ${query}b`, options)).toEqual([]);
    expect(suggestions("/model a ", options)).toEqual([]);
  });

  it("limits command completion to the beginning of the input and honors availability", () => {
    expect(suggestions("/sta")[0]?.replacement).toBe("/status");
    expect(suggestions("please\n/sta")).toEqual([]);
    expect(suggestions("please\n/resume codex", { threads: [thread({ name: "Codex Panel" })] })).toEqual([]);
    expect(suggestions("please\n/model gpt", { models: [model("gpt-5.5", ["medium"])] })).toEqual([]);
    expect(suggestions("please\n/reasoning h", { models: [model("gpt-5.5", ["high"])], currentModel: "gpt-5.5" })).toEqual([]);
    expect(suggestions("/", { available: () => false })).toEqual([]);
    expect(suggestions("/model gpt-5", { models: [model("gpt-5.5", [])], available: () => false })).toEqual([]);
    expect(suggestions("/status")).toEqual([]);
  });

  it("suggests slash subcommands from command definitions", () => {
    expect(replacements(suggestions("/goal "))).toEqual(["set", "edit", "pause", "resume", "clear"]);
    expect(suggestions("/goal p")[0]).toMatchObject({
      display: "pause",
      detail: expect.stringContaining("/goal pause"),
      replacement: "pause",
      appendSpaceOnInsert: true,
    });
    expect(suggestions("/goal pause")).toEqual([]);
    expect(suggestions("/goal set Ship it")).toEqual([]);
    expect(suggestions("/plan p")).toEqual([]);
  });

  it("suggests matching threads and preserves the completed target identity", () => {
    const threads = [
      thread({ id: "019abcde-0000-7000-8000-000000000001", name: "Codex Panel implementation" }),
      thread({ id: "019abcde-0000-7000-8000-000000000002", name: "Another task" }),
    ];

    expect(suggestions("/resume codex", { threads })[0]).toMatchObject({
      display: "Codex Panel implementation",
      detail: "019abcde",
      replacement: '"Codex Panel implementation"',
      appendSpaceOnInsert: true,
      threadCommandTarget: {
        command: "resume",
        threadId: "019abcde-0000-7000-8000-000000000001",
        title: "Codex Panel implementation",
      },
    });
    expect(suggestions("/resume ", { threads })).toHaveLength(2);
    expect(suggestions("/resume 019abcde-0000-7000-8000-000000000001 ", { threads })).toEqual([]);
    expect(suggestions("/fork codex", { threads })).toEqual([]);
  });

  it("does not truncate matching thread suggestions", () => {
    const manyThreads = Array.from({ length: 10 }, (_unused, index) =>
      thread({ id: `thread-${String(index).padStart(2, "0")}`, name: `Alpha ${String(index)}`, updatedAt: index }),
    );
    expect(suggestions("/resume alpha", { threads: manyThreads })).toHaveLength(10);
  });

  it("applies active-thread policies per thread command", () => {
    const threads = [
      thread({ id: "latest", name: "Latest thread" }),
      thread({ id: "current", name: "Current panel thread" }),
      thread({ id: "older", name: "Older thread" }),
    ];

    expect(replacements(suggestions("/archive ", { threads, activeThreadId: "current" }))).toEqual([
      '"Current panel thread"',
      '"Latest thread"',
      '"Older thread"',
    ]);
    expect(replacements(suggestions("/resume ", { threads, activeThreadId: "current" }))).toEqual(['"Latest thread"', '"Older thread"']);
    expect(suggestions("/refer current", { threads, activeThreadId: "current" })).toEqual([]);
    expect(suggestions("/rename current", { threads, activeThreadId: "current" })[0]?.replacement).toBe('"Current panel thread"');
  });

  it("suggests visible model and supported reasoning overrides", () => {
    const models = [
      model("gpt-5.5", ["low", "medium", "high"], {
        supportedReasoningEfforts: [
          { reasoningEffort: "low", description: "" },
          { reasoningEffort: "medium", description: "" },
          { reasoningEffort: "high", description: "Deep reasoning" },
        ],
      }),
      model("gpt-5.4-mini", ["minimal", "low", "medium"]),
      model("hidden-model", ["medium"], { hidden: true }),
    ];

    expect(replacements(suggestions("/model ", { models }))).toEqual(["default", "gpt-5.4-mini", "gpt-5.5"]);
    expect(suggestions("/model hidden", { models })).toEqual([]);
    expect(suggestions("/model gpt-5.5", { models })).toEqual([]);
    expect(suggestions("/reasoning h", { models, currentModel: "gpt-5.5" })[0]).toMatchObject({
      replacement: "high",
      detail: "Deep reasoning",
    });
    expect(suggestions("/reasoning high ", { models, currentModel: "gpt-5.5" })).toEqual([]);
  });

  it("ranks model name prefixes ahead of display name matches", () => {
    const models = [model("alternatives", [], { isDefault: true, displayName: "GPT fallback" }), model("gpt-v2", [])];
    expect(replacements(suggestions("/model gpt", { models }))).toEqual(["gpt-v2", "alternatives"]);
  });

  it("does not invent reasoning effort fallbacks without model metadata", () => {
    expect(suggestions("/reasoning h")).toEqual([]);
    expect(suggestions("/reasoning ", { models: [model("gpt-5.5", [])], currentModel: "gpt-5.5" })).toEqual([
      expect.objectContaining({ replacement: "default" }),
    ]);
  });

  it("suggests only allowed permission profiles", () => {
    const permissionProfiles = [
      { id: ":read-only", description: "Read only", allowed: true },
      { id: ":workspace", description: "Workspace write", allowed: true },
      { id: "DevProfile", description: "Developer profile", allowed: true },
      { id: "reset", description: "Reset-like profile", allowed: true },
      { id: "blocked", description: null, allowed: false },
    ];

    expect(replacements(suggestions("/permissions ", { permissionProfiles }))).toEqual([
      "default",
      ":read-only",
      ":workspace",
      "DevProfile",
      "reset",
    ]);
    expect(suggestions("/permissions work", { permissionProfiles })[0]?.replacement).toBe(":workspace");
    expect(replacements(suggestions("/permissions re", { permissionProfiles }))).toEqual(["reset", ":read-only"]);
    expect(suggestions("/permissions blocked", { permissionProfiles })).toEqual([]);
    expect(suggestions("/permissions DevProfile", { permissionProfiles })).toEqual([]);
  });
});
