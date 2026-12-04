import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { onlineManager } from "@tanstack/query-core";
import { describe, expect, it, vi } from "vitest";
import type { AppServerClientAccess } from "../../../src/app-server/connection/client-access";
import {
  type CatalogHookMetadata,
  type CatalogModel,
  type CatalogSkillMetadata,
  hookItemsFromCatalogHooks,
} from "../../../src/app-server/protocol/catalog";
import { AppServerMetadataQueries } from "../../../src/app-server/query/metadata-queries";
import { AppServerQueryScope } from "../../../src/app-server/query/query-scope";
import type { RuntimePermissionProfileSummary } from "../../../src/domain/runtime/permissions";
import type { RateLimitSnapshot } from "../../../src/domain/runtime/usage";
import { deferred } from "../../support/async";
import { queryScopeWithHandlers } from "./query-scope-fixture";

describe("metadata queries", () => {
  it("tears down observers without notifying them after disposal", async () => {
    const pending = deferred<readonly []>();
    const scope = new AppServerQueryScope(
      { codexPath: "codex", vaultPath: "/vault" },
      {
        withClient: vi.fn(() => pending.promise) as AppServerClientAccess["withClient"],
      },
    );
    const queries = new AppServerMetadataQueries(scope);
    const listener = vi.fn();
    const cleanup = vi.fn();
    const unsubscribe = scope.trackObserver(cleanup);
    queries.observeMetadataResource("models", listener);

    const fetch = queries.fetchModels();
    listener.mockClear();
    scope.dispose();
    unsubscribe();
    expect(cleanup).toHaveBeenCalledOnce();
    pending.resolve([]);
    await fetch.catch(() => undefined);

    expect(listener).not.toHaveBeenCalled();
  });

  it("runs local app-server queries independently of browser network state", async () => {
    const listModels = vi.fn().mockResolvedValue({ data: [catalogModel("local")] });
    const scope = queryScopeWithHandlers({ "model/list": listModels });
    const queries = new AppServerMetadataQueries(scope);
    onlineManager.setOnline(false);

    try {
      await expect(queries.fetchModels()).resolves.toMatchObject([{ model: "local" }]);
      expect(listModels).toHaveBeenCalledOnce();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it.each([false, true])("publishes cached model snapshots immediately (fetching: %s)", async (fetching) => {
    const pending = deferred<{ data: CatalogModel[] }>();
    const listModels = vi
      .fn()
      .mockResolvedValueOnce({ data: [catalogModel("cached")] })
      .mockImplementationOnce(() => pending.promise);
    const scope = queryScopeWithHandlers({ "model/list": listModels });
    const queries = new AppServerMetadataQueries(scope);
    const cached = await queries.fetchModels();
    const refresh = fetching ? queries.refreshModels() : null;
    if (fetching) await nextEventLoopTurn();
    const metadataListener = vi.fn();
    const modelsListener = vi.fn();
    const unsubscribeMetadata = queries.observeMetadataResource("models", metadataListener);
    const models = queries.watchModels(modelsListener);

    try {
      expect(metadataListener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "models", value: cached }));
      expect(modelsListener).toHaveBeenLastCalledWith({ value: cached, error: null, isFetching: fetching });
    } finally {
      unsubscribeMetadata();
      models();
      pending.resolve({ data: [catalogModel("refreshed")] });
      await refresh;
      scope.dispose();
    }
  });

  it("clears snapshots and rejects new reads after disposal", async () => {
    const listModels = vi.fn().mockResolvedValue({ data: [catalogModel("cached")] });
    const scope = queryScopeWithHandlers({ "model/list": listModels });
    const queries = new AppServerMetadataQueries(scope);
    await queries.fetchModels();

    scope.dispose();

    expect(queries.metadataSnapshot("models")).toBeNull();
    await expect(queries.fetchModels()).rejects.toThrow("Codex execution runtime is no longer active.");
    expect(listModels).toHaveBeenCalledOnce();
  });

  it("fetches app-server metadata and models through their respective query records", async () => {
    const model: CatalogModel = {
      ...catalogModel("gpt-meta"),
      supportedReasoningEfforts: [{ reasoningEffort: "high", description: "Thorough reasoning" }],
      serviceTiers: [{ id: "fast", name: "Fast", description: "" }],
    };
    const scope = queryScopeWithHandlers({
      "config/read": vi.fn().mockResolvedValue({}),
      "model/list": vi.fn().mockResolvedValue({ data: [model] }),
      "skills/list": vi.fn().mockResolvedValue({ data: [{ skills: [catalogSkill("writer")] }] }),
      "permissionProfile/list": vi.fn().mockResolvedValue({ data: [permissionProfile(":workspace")], nextCursor: null }),
      "account/rateLimits/read": vi.fn().mockResolvedValue({ rateLimits: appServerRateLimit(64), rateLimitsByLimitId: null }),
    });
    const queries = new AppServerMetadataQueries(scope);

    await queries.refreshAppServerMetadata();
    expect(queries.metadataSnapshot("skills")?.map((skill) => skill.name)).toEqual(["writer"]);
    expect(queries.metadataSnapshot("permissionProfiles")?.map((profile) => profile.id)).toEqual([":workspace"]);
    expect(queries.metadataSnapshot("rateLimits")?.primary?.usedPercent).toBe(64);
    expect(queries.metadataDiagnosticsSnapshot().probes).toMatchObject({
      models: { status: "ok", checkedAt: expect.any(Number) },
      skills: { status: "ok", summary: "1 skills", checkedAt: expect.any(Number) },
      permissionProfiles: { status: "ok", summary: "1 profiles", checkedAt: expect.any(Number) },
      rateLimits: { status: "ok", summary: "available", checkedAt: expect.any(Number) },
    });
    expect(queries.metadataSnapshot("models")).toMatchObject([
      {
        model: "gpt-meta",
        supportedReasoningEfforts: [{ reasoningEffort: "high", description: "Thorough reasoning" }],
        inputModalities: ["text"],
        serviceTiers: [{ id: "fast", name: "Fast" }],
      },
    ]);
  });

  it("publishes the authoritative hook catalog after a mutation", async () => {
    const hooksList = vi.fn().mockResolvedValue({
      data: [{ cwd: "/vault", hooks: [catalogHook({ trustStatus: "trusted" })], warnings: [], errors: [] }],
    });
    const write = vi.fn().mockResolvedValue({});
    const scope = queryScopeWithHandlers({ "config/batchWrite": write, "hooks/list": hooksList });
    const queries = new AppServerMetadataQueries(scope);
    const listener = vi.fn();
    const stop = queries.watchHooks(listener);

    const [untrustedHook] = hookItemsFromCatalogHooks([catalogHook({ trustStatus: "untrusted" })]);
    if (!untrustedHook) throw new Error("Expected hook fixture.");
    await queries.trustHook(untrustedHook);

    expect(write).toHaveBeenCalledOnce();
    expect(hooksList).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenLastCalledWith({
      value: { hooks: [expect.objectContaining({ key: "hook-key", trustStatus: "trusted" })], warnings: [], errors: [] },
      error: null,
      isFetching: false,
    });
    stop();
  });

  it("keeps a successful hook write successful when catalog refresh fails", async () => {
    const failure = new Error("catalog unavailable");
    const hooksList = vi
      .fn()
      .mockResolvedValueOnce({
        data: [{ cwd: "/vault", hooks: [catalogHook({ trustStatus: "untrusted" })], warnings: [], errors: [] }],
      })
      .mockRejectedValue(failure);
    const write = vi.fn().mockResolvedValue({});
    const scope = queryScopeWithHandlers({ "config/batchWrite": write, "hooks/list": hooksList });
    const queries = new AppServerMetadataQueries(scope);
    await queries.refreshHooks();
    const listener = vi.fn();
    const stop = queries.watchHooks(listener);
    const [untrustedHook] = hookItemsFromCatalogHooks([catalogHook({ trustStatus: "untrusted" })]);
    if (!untrustedHook) throw new Error("Expected hook fixture.");

    await expect(queries.trustHook(untrustedHook)).resolves.toBeUndefined();

    expect(write).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenLastCalledWith({
      value: { hooks: [expect.objectContaining({ trustStatus: "untrusted" })], warnings: [], errors: [] },
      error: failure,
      isFetching: false,
    });
    stop();
  });

  it("publishes each metadata resource without waiting for unrelated refreshes", async () => {
    const skills = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const scope = queryScopeWithHandlers(metadataRequestHandlers({ "skills/list": vi.fn(() => skills.promise) }));
    const queries = new AppServerMetadataQueries(scope);
    const runtimeConfigListener = vi.fn();
    const modelsListener = vi.fn();
    const skillsListener = vi.fn();
    const unsubscribers = [
      queries.observeMetadataResource("runtimeConfig", runtimeConfigListener),
      queries.observeMetadataResource("models", modelsListener),
      queries.observeMetadataResource("skills", skillsListener),
    ];
    runtimeConfigListener.mockClear();
    modelsListener.mockClear();
    skillsListener.mockClear();

    const refresh = queries.refreshAppServerMetadata();
    await vi.waitFor(() => {
      expect(runtimeConfigListener).toHaveBeenCalledWith(expect.objectContaining({ id: "runtimeConfig", value: expect.any(Object) }));
      expect(modelsListener).toHaveBeenCalledWith(expect.objectContaining({ id: "models", value: [] }));
    });
    expect(skillsListener).not.toHaveBeenCalled();

    skills.resolve({ data: [{ skills: [catalogSkill("writer")] }] });
    await refresh;

    expect(skillsListener).toHaveBeenCalledWith(
      expect.objectContaining({ id: "skills", value: [expect.objectContaining({ name: "writer" })] }),
    );
    for (const unsubscribe of unsubscribers) unsubscribe();
  });

  it("publishes completed skill refreshes, retains the last catalog on failure and recovers on the next notification", async () => {
    const retry = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const listSkills = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline at startup"))
      .mockReturnValueOnce(retry.promise)
      .mockRejectedValueOnce(new Error("refresh failed"))
      .mockResolvedValueOnce({ data: [{ skills: [catalogSkill("editor")] }] });
    const scope = queryScopeWithHandlers(metadataRequestHandlers({ "skills/list": listSkills }));
    const queries = new AppServerMetadataQueries(scope);
    await queries.ensureAppServerMetadata();

    const listener = vi.fn();
    const unsubscribe = queries.observeMetadataResource("skills", listener);
    try {
      listener.mockClear();
      queries.handleSkillsChanged();
      await nextEventLoopTurn();
      expect(listener).not.toHaveBeenCalled();
      retry.resolve({ data: [{ skills: [catalogSkill("writer")] }] });

      const expectPublication = async (name: string, status: string) => {
        await vi.waitFor(() =>
          expect(listener).toHaveBeenCalledExactlyOnceWith({
            id: "skills",
            value: [expect.objectContaining({ name })],
            probe: expect.objectContaining({ status }),
          }),
        );
        listener.mockClear();
      };
      await expectPublication("writer", "ok");
      queries.handleSkillsChanged();
      await expectPublication("writer", "failed");
      queries.handleSkillsChanged();
      await expectPublication("editor", "ok");
    } finally {
      unsubscribe();
    }
  });

  it("deduplicates metadata resource RPCs across concurrent full refreshes and model reads", async () => {
    const config = deferred<Record<string, never>>();
    const models = deferred<{ data: CatalogModel[] }>();
    const skills = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const profiles = deferred<{ data: RuntimePermissionProfileSummary[]; nextCursor: null }>();
    const limits = deferred<{ rateLimits: ReturnType<typeof appServerRateLimit>; rateLimitsByLimitId: null }>();
    const handlers = {
      "config/read": vi.fn(() => config.promise),
      "model/list": vi.fn(() => models.promise),
      "skills/list": vi.fn(() => skills.promise),
      "permissionProfile/list": vi.fn(() => profiles.promise),
      "account/rateLimits/read": vi.fn(() => limits.promise),
    };
    const scope = queryScopeWithHandlers(handlers);
    const queries = new AppServerMetadataQueries(scope);

    const first = queries.refreshAppServerMetadata();
    const second = queries.refreshAppServerMetadata();
    await nextEventLoopTurn();
    const modelsRead = queries.fetchModels();
    await nextEventLoopTurn();

    for (const handler of Object.values(handlers)) expect(handler).toHaveBeenCalledOnce();
    config.resolve({});
    models.resolve({ data: [catalogModel("gpt-shared")] });
    skills.resolve({ data: [{ skills: [] }] });
    profiles.resolve({ data: [], nextCursor: null });
    limits.resolve({ rateLimits: appServerRateLimit(0), rateLimitsByLimitId: null });
    await Promise.all([first, second]);
    await expect(modelsRead).resolves.toMatchObject([{ model: "gpt-shared" }]);
    expect(handlers["model/list"]).toHaveBeenCalledOnce();
    expect(queries.metadataSnapshot("models")?.map((model) => model.model)).toEqual(["gpt-shared"]);
  });

  it("revalidates an in-flight skills read after a context notification", async () => {
    const stale = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const fresh = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const listSkills = vi
      .fn()
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => fresh.promise);
    const scope = queryScopeWithHandlers(metadataRequestHandlers({ "skills/list": listSkills }));
    const queries = new AppServerMetadataQueries(scope);

    const fullRefresh = queries.ensureAppServerMetadata();
    await nextEventLoopTurn();
    queries.handleSkillsChanged();
    await vi.waitFor(() => expect(listSkills).toHaveBeenCalledTimes(2));
    expect(listSkills).toHaveBeenNthCalledWith(2, { cwds: ["/vault"], forceReload: false });

    stale.resolve({ data: [{ skills: [catalogSkill("old")] }] });
    fresh.resolve({ data: [{ skills: [catalogSkill("new")] }] });
    await fullRefresh;
    await vi.waitFor(() => expect(queries.metadataSnapshot("skills")?.map((skill) => skill.name)).toEqual(["new"]));
  });

  it("loads explicit reviewer requirements without making their failure a config failure", async () => {
    const requirements = vi
      .fn()
      .mockResolvedValueOnce({ requirements: { allowedApprovalsReviewers: ["user"] } })
      .mockRejectedValueOnce(new Error("requirements unavailable"));
    const scope = queryScopeWithHandlers(metadataRequestHandlers({ "configRequirements/read": requirements }));
    const queries = new AppServerMetadataQueries(scope);
    await queries.refreshAppServerMetadata();
    expect(queries.metadataSnapshot("runtimeConfig")?.allowedApprovalsReviewers).toEqual(["user"]);
    await queries.refreshAppServerMetadata();
    expect(queries.metadataSnapshot("runtimeConfig")).not.toBeNull();
    expect(queries.metadataSnapshot("runtimeConfig")?.allowedApprovalsReviewers).toBeUndefined();
  });

  it("rejects an initial metadata refresh when runtime config fails after optional resources settle", async () => {
    const skills = deferred<{ data: { skills: CatalogSkillMetadata[] }[] }>();
    const scope = queryScopeWithHandlers(
      metadataRequestHandlers({
        "config/read": vi.fn().mockRejectedValue(new Error("config offline")),
        "skills/list": vi.fn(() => skills.promise),
      }),
    );
    const queries = new AppServerMetadataQueries(scope);
    let settled = false;
    const refresh = queries.refreshAppServerMetadata().finally(() => {
      settled = true;
    });
    await nextEventLoopTurn();
    expect(settled).toBe(false);

    skills.resolve({ data: [{ skills: [] }] });
    await expect(refresh).rejects.toThrow("config offline");
    expect(queries.metadataSnapshot("runtimeConfig")).toBeNull();
  });

  it("rejects runtime config refresh failures while preserving prior config and refreshed optional resources", async () => {
    const readConfig = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("config offline"));
    const listSkills = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ skills: [catalogSkill("old")] }] })
      .mockResolvedValueOnce({ data: [{ skills: [catalogSkill("new")] }] });
    const scope = queryScopeWithHandlers(metadataRequestHandlers({ "config/read": readConfig, "skills/list": listSkills }));
    const queries = new AppServerMetadataQueries(scope);
    await queries.refreshAppServerMetadata();

    await expect(queries.refreshAppServerMetadata()).rejects.toThrow("config offline");

    expect(queries.metadataSnapshot("runtimeConfig")).not.toBeNull();
    expect(queries.metadataSnapshot("skills")?.map((skill) => skill.name)).toEqual(["new"]);
  });

  it("keeps every last-known-good resource through the full metadata refresh path", async () => {
    const listModels = vi
      .fn()
      .mockResolvedValueOnce({ data: [catalogModel("gpt-cached")] })
      .mockRejectedValueOnce(new Error("models offline"));
    const listSkills = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ skills: [catalogSkill("cached-skill")] }] })
      .mockRejectedValueOnce(new Error("skills offline"));
    const listProfiles = vi
      .fn()
      .mockResolvedValueOnce({ data: [permissionProfile(":cached")], nextCursor: null })
      .mockRejectedValueOnce(new Error("profiles offline"));
    const readRateLimits = vi
      .fn()
      .mockResolvedValueOnce({ rateLimits: appServerRateLimit(17), rateLimitsByLimitId: null })
      .mockRejectedValueOnce(new Error("limits offline"));
    const scope = queryScopeWithHandlers({
      "config/read": vi.fn().mockResolvedValue({}),
      "model/list": listModels,
      "skills/list": listSkills,
      "permissionProfile/list": listProfiles,
      "account/rateLimits/read": readRateLimits,
    });
    const queries = new AppServerMetadataQueries(scope);
    await queries.refreshAppServerMetadata();

    await queries.refreshAppServerMetadata();
    expect(queries.metadataSnapshot("models")?.map((model) => model.model)).toEqual(["gpt-cached"]);
    expect(queries.metadataSnapshot("skills")?.map((skill) => skill.name)).toEqual(["cached-skill"]);
    expect(queries.metadataSnapshot("permissionProfiles")?.map((profile) => profile.id)).toEqual([":cached"]);
    expect(queries.metadataSnapshot("rateLimits")?.primary?.usedPercent).toBe(17);
    expect(queries.metadataDiagnosticsSnapshot().probes).toMatchObject({
      models: { status: "failed" },
      skills: { status: "failed", checkedAt: expect.any(Number) },
      permissionProfiles: { status: "failed", checkedAt: expect.any(Number) },
      rateLimits: { status: "failed", checkedAt: expect.any(Number) },
    });
  });
});

function permissionProfile(id: string): RuntimePermissionProfileSummary {
  return { id, description: null, allowed: true };
}

function catalogModel(model: string): CatalogModel {
  return {
    id: model,
    model,
    displayName: model,
    description: "",
    hidden: false,
    supportedReasoningEfforts: [],
    defaultReasoningEffort: "medium",
    inputModalities: ["text"],
    serviceTiers: [],
    defaultServiceTier: null,
    isDefault: false,
  };
}

function catalogSkill(name: string): CatalogSkillMetadata {
  return {
    name,
    description: "",
    path: `/tmp/${name}`,
    scope: "repo",
    pluginId: null,
    enabled: true,
  };
}

function catalogHook(
  overrides: Partial<Extract<CatalogHookMetadata, { handlerType: "command" }>> = {},
): Extract<CatalogHookMetadata, { handlerType: "command" }> {
  return {
    key: "hook-key",
    eventName: "postToolUse",
    handlerType: "command",
    matcher: "apply_patch",
    command: "node hook.js",
    statusMessage: null,
    sourcePath: "/vault/.codex/hooks.json",
    enabled: true,
    isManaged: false,
    currentHash: "hash",
    trustStatus: "trusted",
    ...overrides,
  };
}

function appServerRateLimit(usedPercent: number): RateLimitSnapshot {
  return {
    limitId: "codex",
    limitName: "Codex",
    primary: { usedPercent, windowDurationMins: 300, resetsAt: null },
    secondary: null,
    individualLimit: null,
    rateLimitReachedType: null,
  };
}

function metadataRequestHandlers(overrides: Record<string, (params: unknown) => Promise<unknown>>) {
  return {
    "config/read": vi.fn().mockResolvedValue({}),
    "configRequirements/read": vi.fn().mockResolvedValue({ requirements: null }),
    "model/list": vi.fn().mockResolvedValue({ data: [] }),
    "skills/list": vi.fn().mockResolvedValue({ data: [{ skills: [] }] }),
    "permissionProfile/list": vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    "account/rateLimits/read": vi.fn().mockResolvedValue({ rateLimits: appServerRateLimit(0), rateLimitsByLimitId: null }),
    ...overrides,
  };
}
