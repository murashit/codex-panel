import type { ComponentChild as UiNode } from "preact";
import type { Thread } from "../../domain/threads/model";
import { shortThreadId } from "../../domain/threads/model";
import { threadCommandDisplayTitle } from "../../domain/threads/title";
import type { SettingsResourceLifecycleState } from "../contracts";
import { ObsidianExtraButton } from "./controls.obsidian";
import { SettingRow, SettingsItems, SettingsStatusRow } from "./layout";
export type ArchivedThreadsViewModel = SettingsResourceLifecycleState & {
  threads: readonly Thread[] | null;
  deleteConfirmThreadId: string | null;
  onRestore: (threadId: string) => void;
  onStartDelete: (threadId: string) => void;
  onDelete: (threadId: string) => void;
};

export function ArchivedThreadsContent({ state }: { state: ArchivedThreadsViewModel }): UiNode {
  const threads = state.threads;
  return (
    <>
      {threads ? <ArchivedThreadList threads={threads} state={state} /> : null}
      {state.kind === "failed" ? (
        <p className="setting-item-description codex-panel-settings__dynamic-section-status">{state.error}</p>
      ) : null}
    </>
  );
}

function ArchivedThreadList({ threads, state }: { threads: readonly Thread[]; state: ArchivedThreadsViewModel }): UiNode {
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  const rows = threads.map((thread) => {
    const title = threadCommandDisplayTitle(thread);
    const prefix = shortThreadId(thread.id);
    const key = `${prefix}:${title}`;
    if (seen.has(key)) ambiguous.add(key);
    else seen.add(key);
    return { thread, title, prefix, key };
  });
  return (
    <SettingsItems className="codex-panel-settings__dynamic-list codex-panel-settings__archived-list">
      {threads.length === 0 ? (
        <SettingsStatusRow>No archived threads.</SettingsStatusRow>
      ) : (
        rows.map(({ thread, title, prefix, key }) => (
          <ArchivedThreadRow
            key={thread.id}
            thread={thread}
            title={title}
            displayId={ambiguous.has(key) ? thread.id : prefix}
            state={state}
          />
        ))
      )}
    </SettingsItems>
  );
}

function ArchivedThreadRow({
  thread,
  title,
  displayId,
  state,
}: {
  thread: Thread;
  title: string;
  displayId: string;
  state: ArchivedThreadsViewModel;
}): UiNode {
  const deleteConfirming = state.deleteConfirmThreadId === thread.id;
  return (
    <SettingRow
      className={`codex-panel-settings__dynamic-row codex-panel-settings__archived-row ${
        deleteConfirming ? "codex-panel-settings__archived-row--delete-confirming" : ""
      }`}
      name={title}
      desc={
        deleteConfirming
          ? `Permanently delete this archived thread (${displayId})? This cannot be undone.`
          : `Updated ${formatThreadDate(thread.updatedAt)} · ${displayId}`
      }
    >
      {!deleteConfirming ? (
        <ObsidianExtraButton
          icon="rotate-ccw"
          label="Restore thread"
          className="codex-panel-settings__archived-restore"
          disabled={state.kind === "loading"}
          onClick={() => {
            state.onRestore(thread.id);
          }}
        />
      ) : null}
      <ObsidianExtraButton
        icon={deleteConfirming ? "check" : "shredder"}
        label="Delete thread"
        className={deleteConfirming ? "codex-panel-settings__archived-delete-confirm" : "codex-panel-settings__archived-delete"}
        disabled={state.kind === "loading"}
        onClick={() => {
          if (deleteConfirming) {
            state.onDelete(thread.id);
          } else {
            state.onStartDelete(thread.id);
          }
        }}
      />
    </SettingRow>
  );
}

function formatThreadDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "unknown";
  return new Date(timestamp * 1000).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
