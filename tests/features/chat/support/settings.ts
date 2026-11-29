import type { PendingRuntimeIntentState } from "../../../../src/features/chat/domain/runtime/state";
import type { ChatPanelSettingsAccess } from "../../../../src/features/chat/host/contracts";
import type { CodexPanelSettings } from "../../../../src/settings/preferences";

export function chatPanelSettingsAccess(settings: CodexPanelSettings): ChatPanelSettingsAccess {
  return {
    referenceActiveNoteOnSend: () => settings.referenceActiveNoteOnSend,
    attachmentFolder: () => settings.attachmentFolder,
    archiveExportEnabled: () => settings.archiveExportEnabled,
    scrollThreadFromComposerEdges: () => settings.scrollThreadFromComposerEdges,
    sendShortcut: () => settings.sendShortcut,
    showToolbar: () => settings.showToolbar,
    newConversationsEphemeral: () => settings.newConversationsEphemeral,
  };
}

export const reservedRuntimeSettings = {
  model: { kind: "set", value: "gpt-5.5" },
  permissionProfile: { kind: "set", value: ":workspace" },
  reasoningEffort: { kind: "set", value: "high" },
  fastMode: { kind: "set", value: "enabled" },
  approvalsReviewer: { kind: "set", value: "auto_review" },
  collaborationMode: { kind: "set", value: "plan" },
} satisfies PendingRuntimeIntentState;
