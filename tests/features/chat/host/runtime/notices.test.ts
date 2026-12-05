import { describe, expect, it, vi } from "vitest";
import type { ModelMetadata, SkillMetadata } from "../../../../../src/domain/runtime/catalog";
import { createMetadataResourceDiagnostics } from "../../../../../src/domain/runtime/diagnostics";
import type { ToolInventorySnapshot } from "../../../../../src/domain/runtime/tool-inventory";
import { runtimeSlashCommands } from "../../../../../src/features/chat/application/slash-commands/execute-runtime";
import { createChatPanelRuntimeNotices } from "../../../../../src/features/chat/host/runtime/notices";
import { modelMetadataFixture } from "../../../../support/model-metadata";
import { runtimeConfigFromAppServerFixture } from "../../../../support/runtime-config";
import { slashRuntimeSettingsFixture } from "../../support/slash-command-ports";
import { sessionFixture } from "../../support/state";

describe("createChatPanelRuntimeNotices", () => {
  it("shows thread status, model and effort from panel state and shared resources", async () => {
    const state = sessionFixture({ activeThread: { id: "thread-1" }, runtime: { active: { modelProvider: "saved-provider" } } });
    const runtimeConfig = runtimeConfigFromAppServerFixture({
      model: "gpt-5.5",
      model_provider: "openai",
      model_reasoning_effort: "high",
      service_tier: "fast",
    });
    const models = [modelMetadataFixture("gpt-5.5")];
    const shared = noticesSharedFixture({
      runtimeConfigSnapshot: () => runtimeConfig,
      modelsSnapshot: () => models,
    });
    const projection = noticesFixture(() => state, shared);

    expect(await diagnosticNotice(projection, "status", "Thread status")).toEqual([
      {
        auditFacts: [
          { key: "Thread", value: "thread-1" },
          { key: "Context", value: "0 tokens. No turns in this thread yet." },
          { key: "Usage Limits", value: "not available" },
        ],
      },
    ]);
    expect(await diagnosticNotice(projection, "model", "Model settings")).toEqual([
      {
        auditFacts: [
          { key: "Model", value: "gpt-5.5" },
          { key: "Override", value: "(none)" },
          { key: "Provider", value: "saved-provider" },
          { key: "Effort", value: "high" },
          { key: "Mode", value: "Default" },
          { key: "Service tier", value: "fast" },
        ],
      },
    ]);
    expect(await diagnosticNotice(projection, "reasoning", "Reasoning effort")).toEqual([
      {
        auditFacts: [
          { key: "Effort", value: "high" },
          { key: "Override", value: "(none)" },
          { key: "Supported", value: "high" },
        ],
      },
    ]);
  });

  it("shows permissions and approvals for the active thread", async () => {
    const state = sessionFixture({
      activeThread: { id: "thread-1" },
      runtime: {
        active: {
          activePermissionProfile: { id: "workspace-write", extends: null },
          sandboxPolicy: {
            type: "workspaceWrite",
            writableRoots: ["/vault/Notes", "/vault-backup"],
            networkAccess: false,
            excludeTmpdirEnvVar: false,
            excludeSlashTmp: false,
          },
          approvalPolicy: "on-request",
          approvalsReviewer: "auto_review",
        },
      },
    });
    const projection = noticesFixture(() => state, noticesSharedFixture());

    expect(await diagnosticNotice(projection, "permissions", "Permissions & Approvals")).toEqual([
      {
        title: "Permissions",
        auditFacts: [
          { key: "Profile", value: "workspace-write" },
          { key: "Sandbox", value: "workspace-write" },
          { key: "Sandbox network", value: "blocked" },
          { key: "Extra writable roots", value: "Vault/Notes, /vault-backup" },
        ],
      },
      {
        title: "Approvals",
        auditFacts: [
          { key: "Approval policy", value: "on-request" },
          { key: "Auto review", value: "on" },
        ],
      },
    ]);
  });

  it.each([
    [{ type: "dangerFullAccess" }, "danger-full-access", "allowed", "all files"],
    [{ type: "externalSandbox", networkAccess: "restricted" }, "external sandbox", "restricted", "-"],
    [{ type: "readOnly", networkAccess: true }, "read-only", "allowed", "-"],
  ] as const)("reports the active sandbox's actual access (%j)", (sandboxPolicy, sandbox, network, roots) => {
    const state = sessionFixture({ activeThread: { id: "thread-1" }, runtime: { active: { sandboxPolicy } } });
    expect(noticesFixture(() => state, noticesSharedFixture()).permissionDetails()[0]?.auditFacts).toEqual([
      { key: "Profile", value: "(legacy sandbox)" },
      { key: "Sandbox", value: sandbox },
      { key: "Sandbox network", value: network },
      { key: "Extra writable roots", value: roots },
    ]);
  });

  it("distinguishes confirmed and pending approval reviewer in diagnostic permission details", () => {
    const state = sessionFixture({
      activeThread: { id: "thread-1" },
      runtime: {
        pending: {
          approvalsReviewer: { kind: "set", value: "auto_review" },
        },
      },
    });
    const runtimeConfig = runtimeConfigFromAppServerFixture({
      approvals_reviewer: "user",
      approval_policy: "on-request",
    });
    const shared = noticesSharedFixture({
      runtimeConfigSnapshot: () => runtimeConfig,
    });
    const projection = noticesFixture(() => state, shared);

    expect(projection.permissionDetails()).toEqual([
      {
        title: "Permissions",
        auditFacts: [
          { key: "Profile", value: "(not reported)" },
          { key: "Sandbox", value: "(not reported)" },
          { key: "Sandbox network", value: "(not reported)" },
          { key: "Extra writable roots", value: "(not reported)" },
        ],
      },
      {
        title: "Approvals",
        auditFacts: [
          { key: "Approval policy", value: "on-request" },
          { key: "Auto review", value: "off; requested on, not confirmed" },
        ],
      },
    ]);
  });

  it("shows pending permission profile reservations in an empty panel", () => {
    const state = sessionFixture({
      runtime: {
        pending: {
          permissionProfile: { kind: "set", value: ":workspace" },
        },
      },
    });
    const projection = noticesFixture(() => state, noticesSharedFixture());

    expect(projection.permissionDetails()[0]?.auditFacts).toEqual([
      { key: "Profile", value: ":workspace" },
      { key: "Sandbox", value: "(not reported)" },
      { key: "Sandbox network", value: "(not reported)" },
      { key: "Extra writable roots", value: "(not reported)" },
    ]);
  });

  it("shows connection and tool inventory diagnostics through /doctor and /tools", async () => {
    const inventory: ToolInventorySnapshot = {
      plugins: [],
      pluginsError: null,
      mcpServers: [
        {
          name: "github",
          environmentId: null,
          authStatus: "oAuth",
          toolCount: 1,
          toolDiscoveryFailed: false,
          connectionStatus: "connected",
        },
      ],
      mcpDiagnostics: [
        {
          name: "github",
          environmentId: null,
          connectionStatus: "connected",
          message: null,
          authenticationIssue: null,
        },
      ],
      mcpError: null,
    };
    const state = sessionFixture({
      connection: {
        initializeResponse: {
          userAgent: "codex-cli/test",
          codexHome: "/codex",
          platformFamily: "unix",
          platformOs: "macos",
        },
      },
    });
    const projection = noticesFixture(() => state, noticesSharedFixture({ toolInventorySnapshot: () => inventory }));

    expect((await diagnosticNotice(projection, "doctor", "Connection diagnostics"))[0]).toMatchObject({
      title: "Process",
      auditFacts: expect.arrayContaining([
        { key: "connection", value: "connected" },
        { key: "Codex App Server", value: "codex-cli/test" },
      ]),
    });
    const toolSections = await diagnosticNotice(projection, "tools", "Codex capabilities");
    expect(toolSections.map((section) => section.title)).toEqual(["Plugins", "Tool providers", "Skills"]);
    expect(toolSections.slice(0, 2)).toEqual([
      { title: "Plugins", auditFacts: [{ key: "Plugins", value: "(none)" }] },
      { title: "Tool providers", auditFacts: [{ key: "github", value: "MCP server, connected, auth OAuth, 1 tool" }] },
    ]);
  });
});

async function diagnosticNotice(
  notices: ReturnType<typeof createChatPanelRuntimeNotices>,
  command: "status" | "model" | "reasoning" | "permissions" | "doctor" | "tools",
  title: string,
) {
  const addStructuredSystemMessage = vi.fn<Parameters<typeof runtimeSlashCommands.status>[0]["addStructuredSystemMessage"]>();
  const addSystemMessage = vi.fn();
  const runtimeSettings = slashRuntimeSettingsFixture();
  await runtimeSlashCommands[command]({ ...notices, runtimeSettings, addSystemMessage, addStructuredSystemMessage }, "");

  expect(addSystemMessage).not.toHaveBeenCalled();
  expect(runtimeSettings.requestModel).not.toHaveBeenCalled();
  expect(runtimeSettings.requestReasoningEffort).not.toHaveBeenCalled();
  expect(addStructuredSystemMessage).toHaveBeenCalledExactlyOnceWith(title, expect.any(Array));
  return addStructuredSystemMessage.mock.calls[0]?.[1] ?? [];
}

type NoticesSharedResources = Parameters<typeof createChatPanelRuntimeNotices>[0]["sharedResources"];

function noticesSharedFixture(overrides: Partial<NoticesSharedResources> = {}): NoticesSharedResources {
  const models: readonly ModelMetadata[] = [];
  const skills: readonly SkillMetadata[] = [];
  const diagnostics = createMetadataResourceDiagnostics();
  return {
    runtimeConfigSnapshot: () => null,
    skillsSnapshot: () => skills,
    rateLimitsSnapshot: () => null,
    modelsSnapshot: () => models,
    metadataDiagnosticsSnapshot: () => diagnostics,
    toolInventorySnapshot: () => null,
    ...overrides,
  };
}

function noticesFixture(
  state: Parameters<typeof createChatPanelRuntimeNotices>[0]["state"],
  sharedResources: Parameters<typeof createChatPanelRuntimeNotices>[0]["sharedResources"],
) {
  return createChatPanelRuntimeNotices({
    state,
    connected: () => true,
    appServerContext: { vaultPath: "/vault", codexPath: "codex" },
    sharedResources,
  });
}
