import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { runtimeConfigFromAppServerFixture } from "../../support/runtime-config";

function startupPolicy(policy: unknown) {
  return runtimeConfigFromAppServerFixture({ approval_policy: policy }).startupPermissions.approvalPolicy;
}

describe("runtime config protocol mapping", () => {
  it("maps the complete non-permission runtime snapshot", () => {
    const config = runtimeConfigFromAppServerFixture({
      model: "gpt-5.6",
      model_provider: "openai",
      model_reasoning_effort: "high",
      model_reasoning_summary: "concise",
      model_verbosity: "low",
      service_tier: "fast",
      model_context_window: 200_000,
      model_auto_compact_token_limit: 180_000,
    });
    expect(config).toMatchObject({
      model: "gpt-5.6",
      modelProvider: "openai",
      reasoningEffort: "high",
      reasoningSummary: "concise",
      verbosity: "low",
      serviceTier: "fast",
      modelContextWindow: 200_000,
      autoCompactTokenLimit: 180_000,
    });
  });

  it.each([
    { mode: "danger-full-access", expected: { type: "dangerFullAccess" } },
    { mode: "read-only", expected: { type: "readOnly", networkAccess: false } },
  ])("maps the $mode sandbox policy", ({ mode, expected }) => {
    expect(runtimeConfigFromAppServerFixture({ sandbox_mode: mode }).startupPermissions.sandboxPolicy).toEqual(expected);
  });

  it.each([
    { profile: ":workspace", legacy: {} },
    {
      profile: "DevProfile",
      legacy: { sandbox_mode: "workspace-write", sandbox_workspace_write: { writable_roots: ["/vault"], network_access: true } },
    },
  ])("uses the named $profile permissions without synthesizing a legacy policy", ({ profile, legacy }) => {
    const config = runtimeConfigFromAppServerFixture({
      default_permissions: profile,
      approval_policy: "on-request",
      approvals_reviewer: "auto_review",
      ...legacy,
    });
    expect(config).toMatchObject({
      approvalsReviewer: "auto_review",
      startupPermissions: { activePermissionProfile: { id: profile, extends: null }, approvalPolicy: "on-request", sandboxPolicy: null },
    });
  });

  it.each([
    { networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
    { networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: false },
    { networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: true },
  ])("preserves distinct legacy workspace sandbox flags: %j", (flags) => {
    const config = runtimeConfigFromAppServerFixture({
      approval_policy: "on-request",
      sandbox_mode: "workspace-write",
      sandbox_workspace_write: {
        writable_roots: ["/vault"],
        network_access: flags.networkAccess,
        exclude_tmpdir_env_var: flags.excludeTmpdirEnvVar,
        exclude_slash_tmp: flags.excludeSlashTmp,
      },
    });
    expect(config).toMatchObject({
      startupPermissions: {
        activePermissionProfile: null,
        approvalPolicy: "on-request",
        sandboxPolicy: { type: "workspaceWrite", writableRoots: ["/vault"], ...flags },
      },
    });
  });

  it.each(["untrusted", "on-request", "never"] as const)("normalizes the %s startup approval policy", (approvalPolicy) => {
    expect(startupPolicy(approvalPolicy)).toBe(approvalPolicy);
  });

  it.each([
    { name: "null", approvalPolicy: null },
    { name: "unknown string", approvalPolicy: "future-policy" },
    { name: "array", approvalPolicy: [] },
    { name: "empty object", approvalPolicy: {} },
    { name: "non-object granular value", approvalPolicy: { granular: "all" } },
  ])("rejects an invalid startup approval policy: $name", ({ approvalPolicy }) => {
    expect(startupPolicy(approvalPolicy)).toBeNull();
  });

  it("preserves independently chosen boolean granular approval flags", () => {
    const flags = fc.record({
      sandbox_approval: fc.boolean(),
      rules: fc.boolean(),
      skill_approval: fc.boolean(),
      request_permissions: fc.boolean(),
      mcp_elicitations: fc.boolean(),
    });
    fc.assert(
      fc.property(flags, (granular) => {
        expect(startupPolicy({ granular })).toEqual({ granular });
      }),
    );
  });

  it("does not grant granular approval flags from truthy non-booleans", () => {
    expect(
      startupPolicy({
        granular: { sandbox_approval: 1, rules: "true", skill_approval: null, request_permissions: {}, mcp_elicitations: [] },
      }),
    ).toEqual({
      granular: { sandbox_approval: false, rules: false, skill_approval: false, request_permissions: false, mcp_elicitations: false },
    });
  });
});
