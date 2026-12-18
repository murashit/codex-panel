import { setImmediate as nextEventLoopTurn } from "node:timers/promises";
import { onlineManager } from "@tanstack/query-core";
import { describe, expect, it, vi } from "vitest";
import {
  type CatalogHookMetadata,
  type CatalogModel,
  type CatalogSkillMetadata,
  hookItemsFromCatalogHooks,
} from "../../../src/app-server/protocol/catalog";
import { AppServerMetadataQueries } from "../../../src/app-server/query/metadata-queries";
import type { RuntimePermissionProfileSummary } from "../../../src/domain/runtime/permissions";
import { expectPending } from "../../support/async";
import { appServerRateLimit, metadataRequestHandlers } from "./metadata-refresh.fixture";
import { catalogModel } from "./provider-cache.fixture";
import { pendingReply, queryScopeWithHandlers, replies, type QueryHandlers } from "./query-scope-fixture";

describe("metadata queries", () => {
  it.each(["success", "failure"])("releases the models observer before a late %s", async (outcome) => {
    const pending = pendingReply({ data: [], nextCursor: null });
    const { scope, queries } = metadataFixture({ "model/list": pending });
    const listener = vi.fn();
    const unsubscribe = queries.observeMetadataResource("models", listener);
    const reading = queries.fetchModels();
    const observed = scope.client
      .getQueryCache()
      .getAll()
      .filter((query) => query.getObserversCount() > 0);
    expect(observed.length).toBeGreaterThan(0);
    scope.dispose();
    for (const query of observed) expect(query.getObserversCount()).toBe(0);
    unsubscribe();
    listener.mockClear();
    if (outcome === "success") pending.release();
    else pending.reject(new Error("late"));
    await reading.catch(() => undefined);
    expect(listener).not.toHaveBeenCalled();
  });

  it("runs local app-server queries independently of browser network state", async () => {
    const listModels = vi.fn().mockResolvedValue({ data: [catalogModel("local")] });
    const { queries } = metadataFixture({ "model/list": listModels });
    onlineManager.setOnline(false);

    try {
      await expect(queries.fetchModels()).resolves.toMatchObject([{ model: "local" }]);
      expect(listModels).toHaveBeenCalledOnce();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it.each([false, true])("publishes cached model snapshots immediately (fetching: %s)", async (fetching) => {
    const pending = pendingReply({ data: [catalogModel("refreshed")] });
    const { scope, queries } = metadataFixture({ "model/list": replies({ data: [catalogModel("cached")] }, pending) });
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
      pending.release();
      await refresh;
      scope.dispose();
    }
  });

  it("clears snapshots and rejects new reads after disposal", async () => {
    const listModels = vi.fn().mockResolvedValue({ data: [catalogModel("cached")] });
    const { scope, queries } = metadataFixture({ "model/list": listModels });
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
    const { queries } = metadataFixture({
      "config/read": vi.fn().mockResolvedValue({}),
      "model/list": vi.fn().mockResolvedValue({ data: [model] }),
      "skills/list": vi.fn().mockResolvedValue(skillsPage("writer")),
      "permissionProfile/list": vi.fn().mockResolvedValue({ data: [permissionProfile(":workspace")], nextCursor: null }),
      "account/rateLimits/read": vi.fn().mockResolvedValue(rateLimits(64)),
    });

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

  it.each([
    ["publishes the authoritative hook catalog after a mutation", null, { key: "hook-key", trustStatus: "trusted" }],
    ["keeps a successful hook write successful when catalog refresh fails", "catalog unavailable", { trustStatus: "untrusted" }],
  ] as const)("%s", async (_, error, hook) => {
    const failure = error ? new Error(error) : undefined;
    const trustStatus = failure ? "untrusted" : "trusted";
    const page = { data: [{ cwd: "/vault", hooks: [catalogHook({ trustStatus })], warnings: [], errors: [] }] };
    const hooksList = failure ? vi.fn().mockResolvedValueOnce(page).mockRejectedValue(failure) : vi.fn().mockResolvedValue(page);
    const write = vi.fn().mockResolvedValue({});
    const { queries } = metadataFixture({ "config/batchWrite": write, "hooks/list": hooksList });
    if (failure) await queries.refreshHooks();
    const listener = vi.fn();
    const stop = queries.watchHooks(listener);
    const [untrustedHook] = hookItemsFromCatalogHooks([catalogHook({ trustStatus: "untrusted" })]);
    if (!untrustedHook) throw new Error("Expected hook fixture.");
    await expect(queries.trustHook(untrustedHook)).resolves.toBeUndefined();

    expect(write).toHaveBeenCalledOnce();
    expect(hooksList).toHaveBeenCalledTimes(failure ? 2 : 1);
    expect(listener).toHaveBeenLastCalledWith({
      value: { hooks: [expect.objectContaining(hook)], warnings: [], errors: [] },
      error: failure ?? null,
      isFetching: false,
    });
    stop();
  });

  it("publishes each metadata resource without waiting for unrelated refreshes", async () => {
    const skills = pendingReply(skillsPage("writer"));
    const { queries } = metadataWithDefaults({ "skills/list": skills });
    const listeners = { runtimeConfig: vi.fn(), models: vi.fn(), skills: vi.fn() };
    const unsubscribers = (["runtimeConfig", "models", "skills"] as const).map((id) => queries.observeMetadataResource(id, listeners[id]));
    for (const listener of Object.values(listeners)) listener.mockClear();

    const refresh = queries.refreshAppServerMetadata();
    await vi.waitFor(() => {
      expect(listeners.runtimeConfig).toHaveBeenCalledWith(expect.objectContaining({ id: "runtimeConfig", value: expect.any(Object) }));
      expect(listeners.models).toHaveBeenCalledWith(expect.objectContaining({ id: "models", value: [] }));
    });
    expect(listeners.skills).not.toHaveBeenCalled();

    skills.release();
    await refresh;

    expect(listeners.skills).toHaveBeenCalledWith(
      expect.objectContaining({ id: "skills", value: [expect.objectContaining({ name: "writer" })] }),
    );
    for (const unsubscribe of unsubscribers) unsubscribe();
  });

  it("publishes completed skill refreshes, retains the last catalog on failure and recovers on the next notification", async () => {
    const retry = pendingReply(skillsPage("writer"));
    const { queries } = metadataWithDefaults({
      "skills/list": replies(new Error("offline at startup"), retry, new Error("refresh failed"), skillsPage("editor")),
    });
    await queries.ensureAppServerMetadata();

    const listener = vi.fn();
    const unsubscribe = queries.observeMetadataResource("skills", listener);
    try {
      listener.mockClear();
      queries.handleSkillsChanged();
      await nextEventLoopTurn();
      expect(listener).not.toHaveBeenCalled();
      retry.release();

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
    const handlers = {
      "config/read": pendingReply({}),
      "model/list": pendingReply({ data: [catalogModel("gpt-shared")] }),
      "skills/list": pendingReply(skillsPage()),
      "permissionProfile/list": pendingReply({ data: [], nextCursor: null }),
      "account/rateLimits/read": pendingReply(rateLimits(0)),
    };
    const { queries } = metadataFixture(handlers);

    const first = queries.refreshAppServerMetadata();
    const second = queries.refreshAppServerMetadata();
    await nextEventLoopTurn();
    const modelsRead = queries.fetchModels();
    await nextEventLoopTurn();

    for (const handler of Object.values(handlers)) expect(handler).toHaveBeenCalledOnce();
    for (const handler of Object.values(handlers)) handler.release();
    await Promise.all([first, second]);
    await expect(modelsRead).resolves.toMatchObject([{ model: "gpt-shared" }]);
    expect(handlers["model/list"]).toHaveBeenCalledOnce();
    expect(queries.metadataSnapshot("models")?.map((model) => model.model)).toEqual(["gpt-shared"]);
  });

  it("revalidates an in-flight skills read after a context notification", async () => {
    const stale = pendingReply(skillsPage("old"));
    const fresh = pendingReply(skillsPage("new"));
    const listSkills = replies(stale, fresh);
    const { queries } = metadataWithDefaults({ "skills/list": listSkills });

    const fullRefresh = queries.ensureAppServerMetadata();
    await nextEventLoopTurn();
    queries.handleSkillsChanged();
    await vi.waitFor(() => expect(listSkills).toHaveBeenCalledTimes(2));
    expect(listSkills).toHaveBeenNthCalledWith(2, { cwds: ["/vault"], forceReload: false });

    stale.release();
    fresh.release();
    await fullRefresh;
    await vi.waitFor(() => expect(queries.metadataSnapshot("skills")?.map((skill) => skill.name)).toEqual(["new"]));
  });

  it("loads explicit reviewer requirements without making their failure a config failure", async () => {
    const requirements = replies({ requirements: { allowedApprovalsReviewers: ["user"] } }, new Error("requirements unavailable"));
    const { queries } = metadataWithDefaults({ "configRequirements/read": requirements });
    await queries.refreshAppServerMetadata();
    expect(queries.metadataSnapshot("runtimeConfig")?.allowedApprovalsReviewers).toEqual(["user"]);
    await queries.refreshAppServerMetadata();
    expect(queries.metadataSnapshot("runtimeConfig")).not.toBeNull();
    expect(queries.metadataSnapshot("runtimeConfig")?.allowedApprovalsReviewers).toBeUndefined();
  });

  it("rejects an initial metadata refresh when runtime config fails after optional resources settle", async () => {
    const skills = pendingReply(skillsPage());
    const { queries } = metadataWithDefaults({
      "config/read": vi.fn().mockRejectedValue(new Error("config offline")),
      "skills/list": skills,
    });
    const refresh = queries.refreshAppServerMetadata();
    await expectPending(refresh);

    skills.release();
    await expect(refresh).rejects.toThrow("config offline");
    expect(queries.metadataSnapshot("runtimeConfig")).toBeNull();
  });

  it("rejects runtime config refresh failures while preserving prior config and refreshed optional resources", async () => {
    const { queries } = metadataWithDefaults({
      "config/read": replies({}, new Error("config offline")),
      "skills/list": replies(skillsPage("old"), skillsPage("new")),
    });
    await queries.refreshAppServerMetadata();

    await expect(queries.refreshAppServerMetadata()).rejects.toThrow("config offline");

    expect(queries.metadataSnapshot("runtimeConfig")).not.toBeNull();
    expect(queries.metadataSnapshot("skills")?.map((skill) => skill.name)).toEqual(["new"]);
  });

  it("keeps every last-known-good resource through the full metadata refresh path", async () => {
    const { queries } = metadataFixture({
      "config/read": vi.fn().mockResolvedValue({}),
      "model/list": replies({ data: [catalogModel("gpt-cached")] }, new Error("models offline")),
      "skills/list": replies(skillsPage("cached-skill"), new Error("skills offline")),
      "permissionProfile/list": replies({ data: [permissionProfile(":cached")], nextCursor: null }, new Error("profiles offline")),
      "account/rateLimits/read": replies(rateLimits(17), new Error("limits offline")),
    });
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

function rateLimits(percent: number) {
  return { rateLimits: appServerRateLimit(percent), rateLimitsByLimitId: null };
}

function permissionProfile(id: string): RuntimePermissionProfileSummary {
  return { id, description: null, allowed: true };
}

function skillsPage(...names: string[]) {
  const skills = names.map((name): CatalogSkillMetadata => ({
    name,
    description: "",
    path: `/tmp/${name}`,
    scope: "repo",
    pluginId: null,
    enabled: true,
  }));
  return { data: [{ skills }] };
}

function metadataFixture(handlers: QueryHandlers) {
  const scope = queryScopeWithHandlers(handlers);
  return { scope, queries: new AppServerMetadataQueries(scope) };
}

function metadataWithDefaults(overrides: Parameters<typeof metadataRequestHandlers>[0]) {
  return metadataFixture(metadataRequestHandlers(overrides));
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
