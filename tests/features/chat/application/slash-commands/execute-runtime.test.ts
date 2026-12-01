import { describe, expect, it, vi } from "vitest";
import { executeRuntimeSlashCommand } from "../../../../../src/features/chat/application/slash-commands/execute-runtime";
import { slashRuntimeSettingsFixture } from "../../support/slash-command-ports";

type RuntimeContext = Parameters<typeof executeRuntimeSlashCommand>[2];

function context(): RuntimeContext {
  return {
    runtimeSettings: slashRuntimeSettingsFixture(),
    addSystemMessage: vi.fn(),
    addStructuredSystemMessage: vi.fn(),
    statusDetails: () => [],
    permissionDetails: () => [],
    connectionDiagnosticDetails: () => [],
    toolInventoryDetails: () => [],
    modelStatusDetails: () => [],
    effortStatusDetails: () => [],
  };
}

describe("runtime slash commands", () => {
  it("returns message text after toggling Plan mode for /plan arguments", async () => {
    const ctx = context();

    const result = await executeRuntimeSlashCommand("plan", "OK, implement it", ctx);

    expect(ctx.runtimeSettings.toggleCollaborationMode).toHaveBeenCalledOnce();
    expect(result).toEqual({ sendText: "OK, implement it" });
  });

  it("toggles auto-review without sending text for bare /auto-review", async () => {
    const ctx = context();

    const result = await executeRuntimeSlashCommand("auto-review", "", ctx);

    expect(ctx.runtimeSettings.toggleAutoReview).toHaveBeenCalledOnce();
    expect(result).toBeUndefined();
  });

  it("shows slash command help as a structured system result", async () => {
    const ctx = context();

    await executeRuntimeSlashCommand("help", "", ctx);

    expect(ctx.addSystemMessage).not.toHaveBeenCalled();
    expect(ctx.addStructuredSystemMessage).toHaveBeenCalledWith("Available slash commands", [
      expect.objectContaining({ title: "Panel actions", auditFacts: expect.arrayContaining([expect.objectContaining({ key: "/clear" })]) }),
      expect.objectContaining({
        title: "Thread settings",
        auditFacts: expect.arrayContaining([expect.objectContaining({ key: "/goal set <objective>" })]),
      }),
      expect.objectContaining({ title: "Diagnostics", auditFacts: expect.arrayContaining([expect.objectContaining({ key: "/status" })]) }),
      expect.objectContaining({
        title: "Composition",
        auditFacts: expect.arrayContaining([expect.objectContaining({ key: "/web <url> [message]" })]),
      }),
    ]);
  });

  it("sets the permission profile for /permissions arguments", async () => {
    const ctx = context();

    await executeRuntimeSlashCommand("permissions", ":workspace", ctx);

    expect(ctx.addStructuredSystemMessage).not.toHaveBeenCalled();
    expect(ctx.runtimeSettings.requestPermissionProfile).toHaveBeenCalledWith(":workspace");
    expect(ctx.runtimeSettings.resetPermissionProfileToConfig).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("Permission profile set to :workspace for subsequent turns.");
  });

  it("routes default permission profile through reset", async () => {
    const ctx = context();

    await executeRuntimeSlashCommand("permissions", "default", ctx);

    expect(ctx.runtimeSettings.resetPermissionProfileToConfig).toHaveBeenCalledOnce();
    expect(ctx.runtimeSettings.requestPermissionProfile).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("Permission profile reset to default for subsequent turns.");
  });

  it("does not announce permission profile changes when applying them fails", async () => {
    const ctx = context();
    ctx.runtimeSettings.requestPermissionProfile = vi.fn().mockResolvedValue(false);

    await executeRuntimeSlashCommand("permissions", ":workspace", ctx);

    expect(ctx.runtimeSettings.requestPermissionProfile).toHaveBeenCalledWith(":workspace");
    expect(ctx.addSystemMessage).not.toHaveBeenCalled();
  });

  it("does not announce model or effort changes when applying them fails", async () => {
    const ctx = context();
    ctx.runtimeSettings.requestModel = vi.fn().mockResolvedValue(false);
    ctx.runtimeSettings.requestReasoningEffort = vi.fn().mockResolvedValue(false);

    await executeRuntimeSlashCommand("model", "gpt-5.5", ctx);
    await executeRuntimeSlashCommand("reasoning", "high", ctx);

    expect(ctx.runtimeSettings.requestModel).toHaveBeenCalledWith("gpt-5.5");
    expect(ctx.runtimeSettings.requestReasoningEffort).toHaveBeenCalledWith("high");
    expect(ctx.addSystemMessage).not.toHaveBeenCalled();
  });

  it("routes default model and reasoning overrides through reset commands", async () => {
    const ctx = context();

    await executeRuntimeSlashCommand("model", "default", ctx);
    await executeRuntimeSlashCommand("reasoning", "default", ctx);

    expect(ctx.runtimeSettings.resetModelToConfig).toHaveBeenCalledOnce();
    expect(ctx.runtimeSettings.resetReasoningEffortToConfig).toHaveBeenCalledOnce();
    expect(ctx.runtimeSettings.requestModel).not.toHaveBeenCalled();
    expect(ctx.runtimeSettings.requestReasoningEffort).not.toHaveBeenCalled();
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("Model reset to default for subsequent turns.");
    expect(ctx.addSystemMessage).toHaveBeenCalledWith("Reasoning effort reset to default for subsequent turns.");
  });

  it("toggles fast mode without sending text", async () => {
    const ctx = context();

    const result = await executeRuntimeSlashCommand("fast", "", ctx);

    expect(ctx.runtimeSettings.toggleFastMode).toHaveBeenCalledOnce();
    expect(result).toBeUndefined();
  });
});
