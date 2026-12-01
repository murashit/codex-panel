import { describe, expect, it, vi } from "vitest";
import type { ClientResponseByMethod } from "../../../src/app-server/connection/client";
import { hookItemsFromCatalogHooks } from "../../../src/app-server/protocol/catalog";
import {
  listHookCatalog,
  listModelMetadata,
  listSkillCatalog,
  setHookItemEnabled,
  trustHookItem,
} from "../../../src/app-server/services/catalog";
import type { AppServerRequestClient } from "../../../src/app-server/services/request-client";
import type { HookMetadata } from "../../../src/generated/app-server/v2/HookMetadata";
import type { Model } from "../../../src/generated/app-server/v2/Model";
import type { SkillMetadata } from "../../../src/generated/app-server/v2/SkillMetadata";

describe("app-server catalog adapters", () => {
  it("reads model options across pages and preserves new server reasoning efforts", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ data: [modelFixture()], nextCursor: "next" } satisfies ClientResponseByMethod["model/list"])
      .mockResolvedValueOnce({
        data: [{ ...modelFixture({ id: "second", model: "other" }), defaultReasoningEffort: "extreme" }],
        nextCursor: null,
      });

    await expect(listModelMetadata({ request })).resolves.toEqual([
      {
        id: "gpt-5.5-id",
        model: "gpt-5.5",
        displayName: "GPT 5.5",
        description: "Primary model",
        hidden: false,
        supportedReasoningEfforts: [
          { reasoningEffort: "low", description: "Low" },
          { reasoningEffort: "high", description: "High" },
        ],
        defaultReasoningEffort: "high",
        inputModalities: ["text"],
        serviceTiers: [{ id: "priority", name: "Fast" }],
        defaultServiceTier: "priority",
        isDefault: true,
      },
      expect.objectContaining({ id: "second", model: "other", defaultReasoningEffort: "extreme" }),
    ]);
    expect(request.mock.calls).toEqual([
      ["model/list", { includeHidden: false, cursor: null, limit: 100 }],
      ["model/list", { includeHidden: false, cursor: "next", limit: 100 }],
    ]);
  });

  it("projects enabled skills with their source and descriptions while counting disabled skills", async () => {
    const skill = skillFixture();
    const request = vi.fn().mockResolvedValue({
      data: [
        {
          cwd: "/vault",
          errors: [],
          skills: [
            skill,
            { ...skill, name: "plugin", scope: "user", pluginId: "notes@marketplace" },
            { ...skill, name: "disabled", enabled: false },
            { ...skill, name: "future", scope: "future-scope" },
          ],
        },
      ],
    });

    await expect(listSkillCatalog({ request }, "/vault")).resolves.toEqual({
      skills: [
        {
          name: "writer",
          description: "Write notes",
          shortDescription: "Write",
          interfaceShortDescription: "Draft",
          path: "/skills/writer",
          scope: "repo",
          pluginId: null,
          enabled: true,
        },
        expect.objectContaining({ name: "plugin", scope: "user", pluginId: "notes@marketplace" }),
        expect.objectContaining({ name: "future", scope: "unknown" }),
      ],
      totalCount: 4,
    });
    expect(request).toHaveBeenCalledWith("skills/list", { cwds: ["/vault"], forceReload: false });
  });

  it("projects only the requested directory's hook definitions and diagnostics", async () => {
    const response = {
      data: [
        { cwd: "/other", hooks: [hookFixture({ key: "other" })], warnings: ["skip"], errors: [] },
        {
          cwd: "/vault",
          hooks: [hookFixture(), { ...hookFixture({ key: "search" }), handlerType: "mcpTool", server: "github", tool: "search_code" }],
          warnings: ["warn"],
          errors: [{ path: "/vault/hooks.json", message: "err" }],
        },
      ],
    } satisfies ClientResponseByMethod["hooks/list"];
    const request = vi.fn().mockResolvedValue(response);
    await expect(listHookCatalog({ request }, "/vault")).resolves.toEqual({
      hooks: [
        {
          key: "hook-key",
          eventName: "postToolUse",
          matcher: "apply_patch",
          handlerSummary: "node hook.js",
          statusMessage: null,
          sourcePath: "/vault/.codex/hooks.json",
          enabled: true,
          isManaged: false,
          currentHash: "hash",
          trustStatus: "modified",
        },
        expect.objectContaining({ key: "search", eventName: "postToolUse", handlerSummary: "github/search_code", trustStatus: "modified" }),
      ],
      warnings: ["warn"],
      errors: ['{"path":"/vault/hooks.json","message":"err"}'],
    });
    expect(request).toHaveBeenCalledWith("hooks/list", { cwds: ["/vault"] });
    await expect(listHookCatalog({ request }, "/missing")).resolves.toEqual({ hooks: [], warnings: [], errors: [] });
  });

  it("writes trusted hook state through config batch updates", async () => {
    const client = {
      request: vi.fn().mockResolvedValue({}),
    } as unknown as AppServerRequestClient;
    const hook = hookItemsFromCatalogHooks([
      hookFixture({ key: "hook-trust", currentHash: "newhash", enabled: false, trustStatus: "modified" }),
    ])[0];
    if (!hook) throw new Error("Expected mapped hook");

    await trustHookItem(client, hook);

    expect(client.request).toHaveBeenCalledWith("config/batchWrite", {
      edits: [
        {
          keyPath: "hooks.state",
          value: {
            "hook-trust": {
              trusted_hash: "newhash",
            },
          },
          mergeStrategy: "upsert",
        },
      ],
      reloadUserConfig: true,
    });
  });

  it("updates hook enablement without rewriting independently managed trust state", async () => {
    const client = {
      request: vi.fn().mockResolvedValue({}),
    } as unknown as AppServerRequestClient;
    const hook = hookItemsFromCatalogHooks([hookFixture({ key: "hook-enabled", currentHash: "trustedhash", trustStatus: "trusted" })])[0];
    if (!hook) throw new Error("Expected mapped hook");

    await setHookItemEnabled(client, hook, false);

    expect(client.request).toHaveBeenCalledWith("config/batchWrite", {
      edits: [
        {
          keyPath: "hooks.state",
          value: {
            "hook-enabled": {
              enabled: false,
            },
          },
          mergeStrategy: "upsert",
        },
      ],
      reloadUserConfig: true,
    });
  });

  it("rejects enablement changes for untrusted hook revisions", async () => {
    const client = {
      request: vi.fn().mockResolvedValue({}),
    } as unknown as AppServerRequestClient;
    const hook = hookItemsFromCatalogHooks([
      hookFixture({ key: "hook-modified", currentHash: "modifiedhash", trustStatus: "modified" }),
    ])[0];
    if (!hook) throw new Error("Expected mapped hook");

    await expect(setHookItemEnabled(client, hook, true)).rejects.toThrow("Trust the current hook definition before enabling it.");
    expect(client.request).not.toHaveBeenCalled();
  });
});

function modelFixture(overrides: Partial<Model> = {}): Model {
  return {
    id: "gpt-5.5-id",
    model: "gpt-5.5",
    upgrade: null,
    upgradeInfo: null,
    availabilityNux: null,
    displayName: "GPT 5.5",
    description: "Primary model",
    modelSpecialty: null,
    hidden: false,
    supportedReasoningEfforts: [
      { reasoningEffort: "low", description: "Low" },
      { reasoningEffort: "high", description: "High" },
    ],
    defaultReasoningEffort: "high",
    inputModalities: ["text"],
    supportsPersonality: false,
    multiAgentVersion: null,
    additionalSpeedTiers: [],
    serviceTiers: [{ id: "priority", name: "Fast", description: "Fast tier" }],
    defaultServiceTier: "priority",
    availableAccessPrograms: null,
    isDefault: true,
    ...overrides,
  };
}

function skillFixture(): SkillMetadata {
  return {
    name: "writer",
    description: "Write notes",
    shortDescription: "Write",
    interface: { shortDescription: "Draft", iconSmallUrl: null, iconLargeUrl: null },
    path: "/skills/writer",
    scope: "repo",
    enabled: true,
    pluginId: null,
  };
}

type CommandHookMetadata = Extract<HookMetadata, { handlerType: "command" }>;

function hookFixture(overrides: Partial<CommandHookMetadata> = {}): CommandHookMetadata {
  return {
    key: "hook-key",
    eventName: "postToolUse",
    handlerType: "command",
    matcher: "apply_patch",
    command: "node hook.js",
    async: false,
    timeoutSec: 10n,
    statusMessage: null,
    additionalContextLimit: null,
    sourcePath: "/vault/.codex/hooks.json",
    source: "project",
    pluginId: null,
    environmentId: null,
    displayOrder: 0n,
    enabled: true,
    isManaged: false,
    currentHash: "hash",
    trustStatus: "modified",
    ...overrides,
  };
}
