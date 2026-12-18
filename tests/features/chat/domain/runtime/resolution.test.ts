import { describe, expect, it } from "vitest";
import {
  resetRuntimeIntentToConfig,
  setCollaborationModeIntent,
  setRuntimeIntentValue,
} from "../../../../../src/features/chat/domain/runtime/intent";
import { resolveRuntimeControls } from "../../../../../src/features/chat/domain/runtime/resolution";
import { runtimeConfigFromAppServerFixture } from "../../../../support/runtime-config";
import { modelFixture, runtimeSnapshot, snapshotConfig } from "./support";

describe("runtime control resolution", () => {
  it("falls back independently for each permission the active thread has not reported", () => {
    const activeUnreported = runtimeSnapshot({
      activeThreadId: "thread",
      runtimeConfig: runtimeConfigFromAppServerFixture({
        approval_policy: "on-request",
        sandbox_mode: "read-only",
      }),
    });
    expect(resolveRuntimeControls(activeUnreported, snapshotConfig(activeUnreported))).toMatchObject({
      permissionProfile: { configured: null, active: null, effective: null, source: "none" },
      sandboxPolicy: {
        configured: { type: "readOnly", networkAccess: false },
        active: null,
        effective: { type: "readOnly", networkAccess: false },
        source: "config",
      },
      approvalPolicy: { configured: "on-request", active: null, effective: "on-request", source: "config" },
    });

    const approvalOnlyReported = runtimeSnapshot({
      activeThreadId: "thread",
      runtimeConfig: runtimeConfigFromAppServerFixture({
        default_permissions: ":workspace",
        approval_policy: "on-request",
      }),
      active: {
        approvalPolicyKnown: true,
        approvalPolicy: "never",
      },
    });
    expect(resolveRuntimeControls(approvalOnlyReported, snapshotConfig(approvalOnlyReported))).toMatchObject({
      permissionProfile: { effective: ":workspace", source: "config" },
      sandboxPolicy: { effective: null, source: "none" },
      approvalPolicy: { effective: "never", source: "active-thread" },
    });
  });

  it("keeps explicitly null thread permissions even when startup supplies all three values", () => {
    const config = runtimeConfigFromAppServerFixture({});
    const snapshot = runtimeSnapshot({
      activeThreadId: "thread",
      runtimeConfig: {
        ...config,
        startupPermissions: {
          activePermissionProfile: { id: ":workspace", extends: null },
          approvalPolicy: "on-request",
          sandboxPolicy: { type: "readOnly", networkAccess: false },
        },
      },
      active: {
        permissionProfileKnown: true,
        approvalPolicyKnown: true,
        sandboxPolicyKnown: true,
        activePermissionProfile: null,
        approvalPolicy: null,
        sandboxPolicy: null,
      },
    });
    const activeNull = { effective: null, source: "active-thread" };
    expect(resolveRuntimeControls(snapshot, snapshotConfig(snapshot))).toMatchObject({
      permissionProfile: activeNull,
      approvalPolicy: activeNull,
      sandboxPolicy: activeNull,
    });
  });

  it.each([":startup", ":workspace"])(
    "resolves the sandbox for a pending profile when the configured profile is %s",
    (configuredProfile) => {
      const configuredPolicy = {
        type: "workspaceWrite" as const,
        writableRoots: ["/vault"],
        networkAccess: true,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: false,
      };
      const runtimeConfig = runtimeConfigFromAppServerFixture({});
      const snapshot = runtimeSnapshot({
        activeThreadId: "thread",
        runtimeConfig: {
          ...runtimeConfig,
          startupPermissions: {
            approvalPolicy: "on-request",
            activePermissionProfile: { id: configuredProfile, extends: null },
            sandboxPolicy: configuredPolicy,
          },
        },
        active: {
          sandboxPolicyKnown: true,
          permissionProfileKnown: true,
          sandboxPolicy: { type: "readOnly", networkAccess: false },
          activePermissionProfile: { id: ":read-only", extends: null },
        },
        pending: { permissionProfile: setRuntimeIntentValue(":workspace") },
      });
      const config = snapshotConfig(snapshot);
      const resolution = resolveRuntimeControls(snapshot, config);

      expect(resolution.permissionProfile).toMatchObject({ effective: ":workspace", source: "pending" });
      expect(resolution.sandboxPolicy).toMatchObject({
        confirmed: { type: "readOnly", networkAccess: false },
        confirmedSource: "active-thread",
        effective: configuredProfile === ":workspace" ? configuredPolicy : null,
        source: "pending",
      });
      expect(resolution.sandboxPolicy.effective).not.toBe(config.startupPermissions.sandboxPolicy);
      expect(resolution.sandboxPolicy.effective).not.toBe(resolution.sandboxPolicy.configured);
    },
  );

  it("resolves auto-review mode from requested, active, then effective config", () => {
    const requested = runtimeSnapshot({
      pending: { approvalsReviewer: setRuntimeIntentValue("user") },
      active: { approvalsReviewer: "auto_review" },
      runtimeConfig: runtimeConfigFromAppServerFixture({ approvals_reviewer: "guardian_subagent" }),
    });
    const active = runtimeSnapshot({
      active: { approvalsReviewer: "user" },
      runtimeConfig: runtimeConfigFromAppServerFixture({ approvals_reviewer: "guardian_subagent" }),
    });
    const configured = runtimeSnapshot({
      runtimeConfig: runtimeConfigFromAppServerFixture({ approvals_reviewer: "guardian_subagent" }),
    });
    const activeGuardian = runtimeSnapshot({
      active: { approvalsReviewer: "guardian_subagent" },
    });

    expect(resolveRuntimeControls(requested, snapshotConfig(requested)).autoReview.active).toBe(false);
    expect(resolveRuntimeControls(active, snapshotConfig(active)).autoReview.active).toBe(false);
    expect(resolveRuntimeControls(configured, snapshotConfig(configured)).autoReview.active).toBe(true);
    expect(resolveRuntimeControls(activeGuardian, snapshotConfig(activeGuardian)).autoReview.active).toBe(true);
  });

  it("uses requested Fast mode above active and configured service tiers", () => {
    const snapshot = runtimeSnapshot({
      active: { serviceTier: "flex" },
      pending: { fastMode: setRuntimeIntentValue("disabled") },
      runtimeConfig: runtimeConfigFromAppServerFixture({ service_tier: "fast" }),
    });
    const resolution = resolveRuntimeControls(snapshot, snapshotConfig(snapshot));

    expect(resolution.serviceTier).toMatchObject({ effective: null, source: "pending" });
    expect(resolution.fastMode).toMatchObject({ active: false, source: "pending" });
  });

  it("keeps a cleared active thread service tier above configured Fast mode", () => {
    const snapshot = runtimeSnapshot({
      activeThreadId: "thread",
      active: { serviceTier: null },
      runtimeConfig: runtimeConfigFromAppServerFixture({ service_tier: "fast" }),
    });
    const resolution = resolveRuntimeControls(snapshot, snapshotConfig(snapshot));

    expect(resolution.fastMode.active).toBe(false);
    expect(resolution.serviceTier).toMatchObject({ effective: null, source: "active-thread" });
  });

  it("resolves all runtime controls through pending, active, and config layers", () => {
    const configured = runtimeSnapshot({
      runtimeConfig: runtimeConfigFromAppServerFixture({
        model: "gpt-config",
        model_reasoning_effort: "medium",
        default_permissions: ":workspace",
        approval_policy: "on-request",
        sandbox_mode: "workspace-write",
        sandbox_workspace_write: {
          writable_roots: ["/vault"],
          network_access: false,
          exclude_tmpdir_env_var: false,
          exclude_slash_tmp: false,
        },
        approvals_reviewer: "auto_review",
        service_tier: "fast",
      }),
    });
    const active = runtimeSnapshot({
      ...configured,
      activeThreadId: "thread",
      active: {
        approvalPolicyKnown: true,
        sandboxPolicyKnown: true,
        permissionProfileKnown: true,
        model: "gpt-active",
        reasoningEffort: "high",
        activePermissionProfile: { id: ":read-only", extends: null },
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        approvalPolicy: "never",
        approvalsReviewer: "user",
        serviceTier: "flex",
      },
    });
    const pending = runtimeSnapshot({
      ...active,
      availableModels: [{ ...modelFixture("gpt-pending"), serviceTiers: [{ id: "priority", name: "Fast" }] }],
      pending: {
        ...active.pending,
        model: setRuntimeIntentValue("gpt-pending"),
        reasoningEffort: setRuntimeIntentValue("low"),
        permissionProfile: setRuntimeIntentValue(":workspace"),
        approvalsReviewer: setRuntimeIntentValue("guardian_subagent"),
        fastMode: setRuntimeIntentValue("enabled"),
      },
    });

    expect(resolveRuntimeControls(configured, snapshotConfig(configured))).toMatchObject({
      model: { effective: "gpt-config", source: "config" },
      reasoningEffort: { effective: "medium", source: "config" },
      permissionProfile: { effective: ":workspace", source: "config" },
      sandboxPolicy: { effective: null, source: "none" },
      approvalPolicy: { effective: "on-request", source: "config" },
      approvalsReviewer: { effective: "auto_review", source: "config" },
      serviceTier: { effective: "fast", source: "config" },
      fastMode: { available: false, active: false },
    });
    expect(resolveRuntimeControls(active, snapshotConfig(active))).toMatchObject({
      model: { effective: "gpt-active", source: "active-thread" },
      reasoningEffort: { effective: "high", source: "active-thread" },
      permissionProfile: { effective: ":read-only", source: "active-thread" },
      sandboxPolicy: { effective: { type: "readOnly", networkAccess: false }, source: "active-thread" },
      approvalPolicy: { effective: "never", source: "active-thread" },
      approvalsReviewer: { effective: "user", source: "active-thread" },
      serviceTier: { effective: "flex", source: "active-thread" },
      fastMode: { active: false, source: "active-thread" },
    });
    expect(resolveRuntimeControls(pending, snapshotConfig(pending))).toMatchObject({
      model: { confirmed: "gpt-active", confirmedSource: "active-thread", effective: "gpt-pending", source: "pending" },
      reasoningEffort: { confirmed: "high", confirmedSource: "active-thread", effective: "low", source: "pending" },
      permissionProfile: { confirmed: ":read-only", confirmedSource: "active-thread", effective: ":workspace", source: "pending" },
      sandboxPolicy: {
        confirmed: { type: "readOnly", networkAccess: false },
        confirmedSource: "active-thread",
        effective: null,
        source: "pending",
      },
      approvalPolicy: { confirmed: "never", confirmedSource: "active-thread", effective: "never", source: "active-thread" },
      approvalsReviewer: { confirmed: "user", confirmedSource: "active-thread", effective: "guardian_subagent", source: "pending" },
      serviceTier: { confirmed: "flex", confirmedSource: "active-thread", effective: "priority", source: "pending" },
      fastMode: {
        active: true,
        confirmedActive: false,
        source: "pending",
        confirmedSource: "active-thread",
        serviceTierRequestValue: "priority",
      },
    });
  });

  it("resolves pending collaboration mode even without an effective model", () => {
    const snapshot = runtimeSnapshot({
      pending: { collaborationMode: setCollaborationModeIntent("plan") },
      runtimeConfig: runtimeConfigFromAppServerFixture({}),
    });

    expect(resolveRuntimeControls(snapshot, snapshotConfig(snapshot)).collaborationMode).toMatchObject({
      pending: setCollaborationModeIntent("plan"),
      confirmed: "default",
      effective: "plan",
      dirty: true,
    });
  });

  it("shows the configured model during a reset while retaining the last confirmed thread model", () => {
    const snapshot = runtimeSnapshot({
      activeThreadId: "thread",
      active: { model: "thread-model" },
      pending: { model: resetRuntimeIntentToConfig() },
      runtimeConfig: runtimeConfigFromAppServerFixture({ model: "configured-model" }),
    });

    expect(resolveRuntimeControls(snapshot, snapshotConfig(snapshot)).model).toMatchObject({
      effective: "configured-model",
      source: "config",
      confirmed: "thread-model",
      confirmedSource: "active-thread",
    });
  });

  it("uses the explicit config when finding supported reasoning efforts", () => {
    const snapshot = runtimeSnapshot({
      pending: { model: resetRuntimeIntentToConfig() },
      runtimeConfig: runtimeConfigFromAppServerFixture({ model: "snapshot-model" }),
      availableModels: [
        {
          ...modelFixture("snapshot-model"),
          supportedReasoningEfforts: ["low"].map((reasoningEffort) => ({ reasoningEffort, description: "" })),
        },
        {
          ...modelFixture("explicit-model"),
          supportedReasoningEfforts: ["high"].map((reasoningEffort) => ({ reasoningEffort, description: "" })),
        },
      ],
    });
    const explicitConfig = runtimeConfigFromAppServerFixture({ model: "explicit-model" });

    expect(resolveRuntimeControls(snapshot, explicitConfig).supportedReasoningEfforts).toEqual(["high"]);
  });

  it("uses an unconfirmed thread tier only while Fast is unchanged", () => {
    const snapshot = runtimeSnapshot({
      active: { serviceTier: "priority", serviceTierKnown: false },
      runtimeConfig: runtimeConfigFromAppServerFixture({ service_tier: "flex" }),
    });
    const config = snapshotConfig(snapshot);
    expect(resolveRuntimeControls(snapshot, config).serviceTier).toMatchObject({ effective: "priority", source: "active-thread" });

    const pending = runtimeSnapshot({ ...snapshot, pending: { fastMode: setRuntimeIntentValue("disabled") } });
    expect(resolveRuntimeControls(pending, config).serviceTier).toMatchObject({
      pending: { kind: "unchanged" },
      confirmed: "flex",
      confirmedSource: "config",
      effective: null,
      source: "pending",
    });
  });

  it.each([
    { name: "Fast", id: "catalog-fast", received: "catalog-fast", fast: true },
    { name: "Fast", id: "priority", received: "fast", fast: true },
    { name: "Fast", id: "priority", received: "default", fast: false },
    { name: "Priority", id: "priority", received: "priority", fast: false },
    { name: "Flex", id: "flex", received: "flex", fast: false },
  ])("classifies a received $received tier with a catalog $name option", ({ name, id, received, fast }) => {
    const snapshot = runtimeSnapshot({
      activeThreadId: "thread",
      active: { model: "gpt-5.5", serviceTier: received },
      availableModels: [{ ...modelFixture("gpt-5.5"), serviceTiers: [{ id, name }] }],
    });
    const resolution = resolveRuntimeControls(snapshot, snapshotConfig(snapshot));
    expect(resolution.serviceTier.effective).toBe(received);
    expect(resolution.fastMode.active).toBe(fast);
    expect(resolution.fastMode.serviceTierRequestValue).toBe(name === "Fast" ? id : null);
  });
});
