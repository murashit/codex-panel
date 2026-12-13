# Design

## What belongs in the panel

Before adding state or coordination, check what the current owner knows and what Codex or Obsidian guarantees.

Codex owns threads, permissions and execution. Expose a Codex setting when users need it during a conversation and apply it through Codex. Limit protocol workarounds to supported app-server versions. Store Panel preferences in the vault. Notes, attachments and vault tool results supply context without granting access.

## Which state wins

- **Across runtimes.** The Codex executable and exact vault root identify the context. List, start, resume for chat and fork in that root. Turns inherit the session directory. A command can report its own directory. Discard results from a retired context.
- **Across panels.** Give each persistent thread at most one panel owner. Apply the same action rules everywhere. Closing a view dismisses local work. Let committed changes reach other views and finish cleanup in the same context.
- **Across refreshes.** Reflect successful actions everywhere the thread appears. Preserve established facts through partial pages and failed refreshes. Changes from independent Codex clients can arrive on a later read.

## Interaction principles

Offer controls with clear effects on the active thread. Prompt for server requests the user can answer in context. Route others to diagnostics. On failure, explain the outcome and the next available action.

Follow Obsidian conventions and reserve custom treatment for Codex-specific states. Preserve the reader's place as content arrives and keep live items recognizable in history.
