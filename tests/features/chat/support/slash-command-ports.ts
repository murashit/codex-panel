import { vi } from "vitest";
import type { SlashCommandExecutionContext } from "../../../../src/features/chat/application/slash-commands/execution-contracts";
import { emptyComposerInputSnapshot } from "./composer-input";

export function slashSubmissionFixture(inputSnapshot = emptyComposerInputSnapshot()) {
  return { inputSnapshot, isCurrent: vi.fn(() => true), adoptPanelTarget: vi.fn() } satisfies SlashCommandExecutionContext["submission"];
}

export function slashRuntimeSettingsFixture(): SlashCommandExecutionContext["runtimeSettings"] {
  return {
    toggleFastMode: vi.fn(),
    toggleCollaborationMode: vi.fn(),
    toggleAutoReview: vi.fn(),
    requestModel: vi.fn().mockResolvedValue(true),
    resetModelToConfig: vi.fn().mockResolvedValue(true),
    requestPermissionProfile: vi.fn().mockResolvedValue(true),
    resetPermissionProfileToConfig: vi.fn().mockResolvedValue(true),
    requestReasoningEffort: vi.fn().mockResolvedValue(true),
    resetReasoningEffortToConfig: vi.fn().mockResolvedValue(true),
  };
}
