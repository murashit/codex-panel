import { DEFAULT_CODEX_PATH } from "../constants";
import type { SendShortcut } from "../domain/input/send-shortcut";
import { isObjectValue } from "../domain/objects/object-value";
import { normalizeReasoningEffort } from "../domain/runtime/catalog";

export const DEFAULT_ATTACHMENT_FOLDER = "Codex Attachments";
export const DEFAULT_ARCHIVE_EXPORT_FOLDER_TEMPLATE = "Codex Archives";
export const DEFAULT_ARCHIVE_EXPORT_FILENAME_TEMPLATE = "{{date}} {{time}} {{title}} {{shortId}}.md";

export function normalizeSettings(storedSettings: unknown) {
  const record = asRecord(storedSettings);
  const sendShortcut: SendShortcut = record["sendShortcut"] === "mod-enter" ? "mod-enter" : "enter";
  return {
    codexPath: trimmedText(record["codexPath"]) ?? DEFAULT_CODEX_PATH,
    threadNamingModel: trimmedText(record["threadNamingModel"]),
    threadNamingEffort: normalizeReasoningEffort(record["threadNamingEffort"]),
    rewriteSelectionModel: trimmedText(record["rewriteSelectionModel"]),
    rewriteSelectionEffort: normalizeReasoningEffort(record["rewriteSelectionEffort"]),
    desktopNotifications: booleanOrDefault(record["desktopNotifications"], false),
    showToolbar: booleanOrDefault(record["showToolbar"], true),
    newConversationsEphemeral: booleanOrDefault(record["newConversationsEphemeral"], false),
    sendShortcut,
    scrollThreadFromComposerEdges: booleanOrDefault(record["scrollThreadFromComposerEdges"], false),
    referenceActiveNoteOnSend: booleanOrDefault(record["referenceActiveNoteOnSend"], false),
    attachmentFolder: trimmedText(record["attachmentFolder"]) ?? DEFAULT_ATTACHMENT_FOLDER,
    archiveExportEnabled: booleanOrDefault(record["archiveExportEnabled"], false),
    archiveExportFolderTemplate: trimmedText(record["archiveExportFolderTemplate"]) ?? DEFAULT_ARCHIVE_EXPORT_FOLDER_TEMPLATE,
    archiveExportFilenameTemplate: trimmedText(record["archiveExportFilenameTemplate"]) ?? DEFAULT_ARCHIVE_EXPORT_FILENAME_TEMPLATE,
    archiveExportTags: trimmedText(record["archiveExportTags"]) ?? "",
  };
}

export type CodexPanelSettings = ReturnType<typeof normalizeSettings>;
export const DEFAULT_SETTINGS = normalizeSettings(null);

export function isCodexPanelSettingsKey(key: string): key is keyof CodexPanelSettings {
  return Object.hasOwn(DEFAULT_SETTINGS, key);
}

export type TextPreferenceKey =
  | "codexPath"
  | "attachmentFolder"
  | "archiveExportFolderTemplate"
  | "archiveExportFilenameTemplate"
  | "archiveExportTags";

export function normalizeTextPreference(key: TextPreferenceKey, value: unknown): string {
  return trimmedText(value) ?? DEFAULT_SETTINGS[key];
}

export function settingsMatchStoredSettings(storedSettings: unknown, settings: CodexPanelSettings): boolean {
  const record = asRecord(storedSettings);
  const keys = Object.keys(record);
  return (
    keys.length === Object.keys(DEFAULT_SETTINGS).length &&
    keys.every((key) => isCodexPanelSettingsKey(key) && record[key] === settings[key])
  );
}

function asRecord(value: unknown): Record<string, unknown> {
  return isObjectValue(value) ? value : {};
}

function trimmedText(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

function booleanOrDefault(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}
