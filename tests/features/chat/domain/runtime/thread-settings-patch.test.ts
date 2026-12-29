import { describe, expect, it } from "vitest";
import {
  resetRuntimeIntentToConfig,
  setCollaborationModeIntent,
  setRuntimeIntentValue,
} from "../../../../../src/features/chat/domain/runtime/intent";
import {
  pendingRuntimeSettingsPatch,
  permissionProfileRequestForThreadStart,
  serviceTierRequestForThreadStart,
} from "../../../../../src/features/chat/domain/runtime/thread-settings-patch";
import { runtimeConfigFromAppServerFixture } from "../../../../support/runtime-config";
import { modelFixture, runtimeSnapshot, snapshotConfig } from "./support";

describe("runtime thread settings patch", () => {
  it("sends the pending permission profile without copying reported permissions", () => {
    const snapshot = runtimeSnapshot({
      activeThreadId: "thread",
      active: {
        approvalPolicyKnown: true,
        sandboxPolicyKnown: true,
        permissionProfileKnown: true,
        approvalPolicy: "on-request",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        activePermissionProfile: null,
      },
      pending: {
        permissionProfile: setRuntimeIntentValue(":workspace"),
      },
    });

    expect(pendingRuntimeSettingsPatch(snapshot, snapshotConfig(snapshot)).update).toEqual({ permissions: ":workspace" });
  });

  it("omits an unsupported permission reset when config only defines a legacy sandbox", () => {
    const snapshot = runtimeSnapshot({
      activeThreadId: "thread",
      runtimeConfig: runtimeConfigFromAppServerFixture({
        sandbox_mode: "workspace-write",
        sandbox_workspace_write: {
          writable_roots: ["/vault"],
          network_access: false,
          exclude_tmpdir_env_var: false,
          exclude_slash_tmp: false,
        },
      }),
      active: {
        sandboxPolicyKnown: true,
        permissionProfileKnown: true,
        activePermissionProfile: { id: ":workspace", extends: null },
        sandboxPolicy: null,
      },
      pending: { permissionProfile: resetRuntimeIntentToConfig() },
    });

    expect(pendingRuntimeSettingsPatch(snapshot, snapshotConfig(snapshot)).update).toEqual({});
  });

  it("selects config permission profiles for empty-panel thread starts", () => {
    const configured = runtimeSnapshot({
      runtimeConfig: runtimeConfigFromAppServerFixture({
        default_permissions: ":workspace",
      }),
    });

    expect(permissionProfileRequestForThreadStart(configured, snapshotConfig(configured))).toBe(":workspace");

    const pending = runtimeSnapshot({
      runtimeConfig: runtimeConfigFromAppServerFixture({
        default_permissions: ":workspace",
      }),
      pending: { permissionProfile: setRuntimeIntentValue(":read-only") },
    });

    expect(permissionProfileRequestForThreadStart(pending, snapshotConfig(pending))).toBe(":read-only");

    const legacySandbox = runtimeSnapshot({
      runtimeConfig: runtimeConfigFromAppServerFixture({
        sandbox_mode: "workspace-write",
      }),
    });

    expect(permissionProfileRequestForThreadStart(legacySandbox, snapshotConfig(legacySandbox))).toBeUndefined();
  });

  it("sends configured model and effort values for reset intents", () => {
    const snapshot = runtimeSnapshot({
      pending: {
        model: resetRuntimeIntentToConfig(),
        reasoningEffort: resetRuntimeIntentToConfig(),
      },
    });

    expect(pendingRuntimeSettingsPatch(snapshot, snapshotConfig(snapshot))).toMatchObject({
      update: { model: "gpt-5.5", effort: "high" },
      collaborationModeWarning: null,
    });
  });

  it("keeps an explicit effort clear distinct from a reset without a configured value", () => {
    const snapshot = runtimeSnapshot({
      active: { reasoningEffort: "high" },
      pending: { model: resetRuntimeIntentToConfig(), reasoningEffort: setRuntimeIntentValue(null) },
    });
    const patch = pendingRuntimeSettingsPatch(snapshot, runtimeConfigFromAppServerFixture({}));
    expect(patch.update).toStrictEqual({ effort: null });
    expect(patch.intents).not.toHaveProperty("model");
    expect(patch.intents.reasoningEffort).toBe(snapshot.pending.reasoningEffort);
  });

  it("projects explicit runtime intents into settings payload values", () => {
    const snapshot = runtimeSnapshot({
      pending: {
        approvalsReviewer: setRuntimeIntentValue("auto_review"),
        model: setRuntimeIntentValue("gpt-5.4"),
        reasoningEffort: setRuntimeIntentValue("low"),
      },
    });

    expect(pendingRuntimeSettingsPatch(snapshot, snapshotConfig(snapshot))).toMatchObject({
      update: { model: "gpt-5.4", effort: "low", approvalsReviewer: "auto_review" },
      collaborationModeWarning: null,
    });
  });

  it("omits reported runtime settings when no change is requested", () => {
    const snapshot = runtimeSnapshot({
      activeThreadId: "thread",
      active: { model: "gpt-5-active", serviceTier: "fast", collaborationMode: null },
      runtimeConfig: runtimeConfigFromAppServerFixture({}),
    });

    expect(pendingRuntimeSettingsPatch(snapshot, snapshotConfig(snapshot))).toEqual({
      update: {},
      intents: {},
      matches: expect.any(Function),
      collaborationModeWarning: null,
    });
  });

  it("keeps model reset tied to config when active thread model differs", () => {
    const snapshot = runtimeSnapshot({
      active: { model: "gpt-5-active" },
      pending: { model: resetRuntimeIntentToConfig() },
      runtimeConfig: runtimeConfigFromAppServerFixture({
        model_reasoning_effort: "high",
        service_tier: "flex",
        model_context_window: 100_000,
      }),
    });

    expect(pendingRuntimeSettingsPatch(snapshot, snapshotConfig(snapshot))).toEqual({
      update: {},
      intents: {},
      matches: expect.any(Function),
      collaborationModeWarning: null,
    });
  });

  it("checks the model and nullable effort carried only inside Plan without consuming their intents", () => {
    const snapshot = runtimeSnapshot({
      active: { model: "chosen" },
      runtimeConfig: runtimeConfigFromAppServerFixture({}),
      pending: { collaborationMode: setCollaborationModeIntent("plan") },
    });
    const patch = pendingRuntimeSettingsPatch(snapshot, snapshotConfig(snapshot));
    const reported = { ...snapshot.active, collaborationMode: "plan" as const };
    expect(patch.intents).toStrictEqual({ collaborationMode: snapshot.pending.collaborationMode });
    expect(patch.matches(reported)).toBe(true);
    expect(patch.matches({ ...reported, model: "other" })).toBe(false);
    expect(patch.matches({ ...reported, reasoningEffort: "low" })).toBe(false);
    expect(patch.matches(snapshot.active)).toBe(false);
  });

  it("sends a Plan using the selected model and effort, with the reviewer outside the Plan settings", () => {
    const snapshot = runtimeSnapshot({
      pending: {
        collaborationMode: setCollaborationModeIntent("plan"),
        model: setRuntimeIntentValue("chosen-model"),
        reasoningEffort: setRuntimeIntentValue("low"),
        approvalsReviewer: setRuntimeIntentValue("auto_review"),
      },
    });

    const patch = pendingRuntimeSettingsPatch(snapshot, snapshotConfig(snapshot));
    expect(patch.update).toEqual({
      model: "chosen-model",
      effort: "low",
      approvalsReviewer: "auto_review",
      collaborationMode: {
        mode: "plan",
        settings: { model: "chosen-model", reasoningEffort: "low", developerInstructions: null },
      },
    });
    expect(patch.collaborationModeWarning).toBeNull();
  });

  it("preserves other settings while warning that Plan mode has no effective model", () => {
    const snapshot = runtimeSnapshot({
      runtimeConfig: runtimeConfigFromAppServerFixture({}),
      pending: {
        collaborationMode: setCollaborationModeIntent("plan"),
        approvalsReviewer: setRuntimeIntentValue("auto_review"),
      },
    });

    expect(pendingRuntimeSettingsPatch(snapshot, snapshotConfig(snapshot))).toMatchObject({
      update: { approvalsReviewer: "auto_review" },
      collaborationModeWarning: "missing-model",
    });
  });

  it("uses the explicit config for collaboration mode thread settings", () => {
    const snapshot = runtimeSnapshot({
      pending: { collaborationMode: setCollaborationModeIntent("plan") },
      runtimeConfig: runtimeConfigFromAppServerFixture({
        model: "snapshot-model",
        model_reasoning_effort: "low",
      }),
    });
    const explicitConfig = runtimeConfigFromAppServerFixture({
      model: "explicit-model",
      model_reasoning_effort: "high",
    });

    expect(pendingRuntimeSettingsPatch(snapshot, explicitConfig)).toMatchObject({
      update: {
        collaborationMode: {
          mode: "plan",
          settings: {
            model: "explicit-model",
            reasoningEffort: "high",
            developerInstructions: null,
          },
        },
      },
      collaborationModeWarning: null,
    });
  });

  it("uses the active model for Plan without requesting direct runtime changes", () => {
    const snapshot = runtimeSnapshot({
      pending: { collaborationMode: setCollaborationModeIntent("plan") },
      active: { model: "gpt-5-active", serviceTier: "fast" },
      runtimeConfig: runtimeConfigFromAppServerFixture({}),
    });

    expect(pendingRuntimeSettingsPatch(snapshot, snapshotConfig(snapshot)).update).toEqual({
      collaborationMode: {
        mode: "plan",
        settings: { model: "gpt-5-active", reasoningEffort: null, developerInstructions: null },
      },
    });
  });

  it("serializes disabled Fast mode as a null service tier request", () => {
    const snapshot = runtimeSnapshot({
      runtimeConfig: runtimeConfigFromAppServerFixture({ service_tier: "fast" }),
      pending: { fastMode: setRuntimeIntentValue("disabled") },
    });

    const config = snapshotConfig(snapshot);
    expect(serviceTierRequestForThreadStart(snapshot, config)).toBeNull();
    const patch = pendingRuntimeSettingsPatch(snapshot, config);
    expect(patch.update).toStrictEqual({ serviceTier: null });
    expect(patch.intents.fastMode).toBe(snapshot.pending.fastMode);
    expect(patch.matches({ ...snapshot.active, serviceTier: "default" })).toBe(true);
    expect(patch.matches({ ...snapshot.active, serviceTier: "priority" })).toBe(false);
  });

  it("omits an unavailable Fast tier even when a different tier is configured", () => {
    const snapshot = runtimeSnapshot({
      pending: { fastMode: setRuntimeIntentValue("enabled") },
      runtimeConfig: runtimeConfigFromAppServerFixture({ service_tier: "flex" }),
    });
    const config = snapshotConfig(snapshot);
    expect(serviceTierRequestForThreadStart(snapshot, config)).toBeUndefined();
    const patch = pendingRuntimeSettingsPatch(snapshot, config);
    expect(patch.update).toStrictEqual({});
    expect(patch.intents).toStrictEqual({});
    expect(patch.matches({ ...snapshot.active, serviceTier: "priority" })).toBe(true);
  });

  it("serializes requested fast mode using the catalog Fast service tier id", () => {
    const model = {
      ...modelFixture("gpt-5.5"),
      serviceTiers: [{ id: "priority", name: "Fast" }],
    };
    const snapshot = runtimeSnapshot({
      pending: { fastMode: setRuntimeIntentValue("enabled") },
      runtimeConfig: runtimeConfigFromAppServerFixture({ model: "gpt-5.5" }),
      availableModels: [model],
    });

    expect(serviceTierRequestForThreadStart(snapshot, snapshotConfig(snapshot))).toBe("priority");
  });

  it("omits service tier when neither config nor pending intent selects one", () => {
    const snapshot = runtimeSnapshot({ runtimeConfig: runtimeConfigFromAppServerFixture({}) });

    expect(serviceTierRequestForThreadStart(snapshot, snapshotConfig(snapshot))).toBeUndefined();
  });

  it("passes through configured non-fast service tier ids", () => {
    const snapshot = runtimeSnapshot({ runtimeConfig: runtimeConfigFromAppServerFixture({ service_tier: "flex" }) });

    expect(serviceTierRequestForThreadStart(snapshot, snapshotConfig(snapshot))).toBe("flex");
  });
});
