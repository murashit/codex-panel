# Design

## What belongs in the panel

Codex defines how threads, permissions, and execution work. The panel gives those capabilities an Obsidian interface. Add a Codex setting here when users need to manage it in context, and apply the change through Codex. Store preferences in the vault when they govern the panel's own behavior. Limit protocol compatibility work to app-server versions the panel supports.

Notes, attachments, and read-only vault tool results supply context for a prompt. They grant no permissions. Codex remains responsible for authorizing resource access.

## Which state wins

A successful action in one panel should be visible wherever the affected thread appears. An incomplete page or failed refresh must preserve facts already established for that thread. Updates from independent Codex clients may converge on a later read.

Treat the Codex executable and vault root together as the runtime context. A result from a retired context cannot update its replacement. Within the same context, closing a view dismisses its local work but must still allow a committed change to reach other views and required cleanup to finish.

Each panel is an independent working surface. Give a persistent thread at most one panel owner so two panels cannot drive the same conversation. Actions available from several surfaces should obey the same thread-state rules.

## Interaction principles

Offer a runtime control when its effect on the active thread is clear. Turn a server request into an interaction when the user can answer it in context. Keep other requests with diagnostics, and show troubleshooting details that help the user take action.

Keep conversation items recognizable as they move from a live response into history. Preserve the reader's place when content arrives. Follow Obsidian's interaction conventions and reserve custom treatment for states specific to Codex.

## Guarantees by workflow

| When you… | What should hold |
| --- | --- |
| Compose a prompt or rewrite a selection | A failed send preserves what you typed next. A rewrite applies only to the original selection. [Draft recovery](oracle-laws.md#composerdraft-claim) · [Rewrite target](oracle-laws.md#rewriteeditor-target) |
| Follow a response or answer a request | A refresh keeps the live answer visible. A response to a child request belongs to the turn that asked. [History refresh](oracle-laws.md#historyrefresh) · [Child requests](oracle-laws.md#inboundchild-answer) |
| Fork a conversation | The chosen answer determines the fork. Cancelling preserves the draft, and retrying a failed submission leaves the source available until the new turn is accepted. [Choose an answer](oracle-laws.md#streamfork-menu) · [Discard consent](oracle-laws.md#forkdiscard-consent) · [Retry](oracle-laws.md#submissionfork-retry) |
| Resume or rename a thread across panels | One panel owns the persistent thread. A late resume cannot undo a confirmed rename. [Panel ownership](oracle-laws.md#workspacepersistent-owner) · [Rename](oracle-laws.md#runtimeconfirmed-rename) |
| Edit settings while other changes arrive | Unsaved input stays in the editor. Confirmed changes to different preferences survive together. [Focused input](oracle-laws.md#settingsfocused-input) · [Concurrent edits](oracle-laws.md#settingsconcurrent-edits) |

Some guarantees belong to a lower-level caller. For example, a request must settle once across a reply, timeout and disconnect, and vault writes to one destination must wait their turn. [RPC settlement](oracle-laws.md#rpcrequest-settlement) · [Vault writes](oracle-laws.md#vaultwrite-lock)
