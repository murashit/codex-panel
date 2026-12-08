# Design

## What belongs in the panel

Codex defines how threads, permissions, and execution work. The panel gives those capabilities an Obsidian interface. Add a Codex setting here when users need to manage it in context, and apply the change through Codex. Store preferences in the vault when they govern the panel's own behavior. Limit protocol compatibility work to app-server versions the panel supports.

Notes, attachments, and read-only vault tool results supply context for a prompt. They grant no permissions. Codex remains responsible for authorizing resource access.

## Which state wins

A successful action in one panel should be visible wherever the affected thread appears. An incomplete page or failed refresh must preserve facts already established for that thread. Updates from independent Codex clients may converge on a later read.

Treat the Codex executable and vault root together as the runtime context. List conversations for the exact vault root; pass that root when starting, resuming for chat, or forking a conversation. Turns inherit the session’s working directory. A command can still report its own working directory. A result from a retired context cannot update its replacement. Within the same context, closing a view dismisses its local work but must still allow a committed change to reach other views and required cleanup to finish.

Each panel is an independent working surface. Give a persistent thread at most one panel owner so two panels cannot drive the same conversation. Actions available from several surfaces should obey the same thread-state rules.

## Interaction principles

Offer a runtime control when its effect on the active thread is clear. Turn a server request into an interaction when the user can answer it in context. Keep other requests with diagnostics, and show troubleshooting details that help the user take action.

Keep conversation items recognizable as they move from a live response into history. Preserve the reader's place when content arrives. Follow Obsidian's interaction conventions and reserve custom treatment for states specific to Codex.
