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

## Subscription handoffs

Panel shares a connection. If A releases a thread while its resume is pending and B claims it before the reply, that success serves B. If the reply arrives between the release and the claim, unsubscribe and resume for B. An acknowledged subscription needs no second resume until release or connection replacement. A failed request establishes nothing. A passive observer can require cleanup without proving the server attached the thread.

## Saving conversations

A saved note is a transcript the user can edit. Preserve the order and multiplicity of messages, including identical questions asked twice. When saving is requested, finish the export before archiving. An archive failure still leaves the saved note available. After an archive failure, saving again must create a new note because the first may already contain edits. Archiving alone leaves the first note untouched.

Concurrent exports to the same vault can choose the same free filename. Serialize selection and creation in arrival order across destinations sharing the vault key. Failure releases the next writer. An unrelated vault has its own namespace. This coordination covers cooperating writers in the same runtime.

## Drafts and selections

A send claims the text and attachments present at submission. Later typing belongs to the next draft. If the send fails, the user needs both pieces of text. A pending attachment or goal save likewise belongs to the draft that started it, even when another draft has identical text.

A quote identifies a source occurrence. Two paragraphs with identical words can have different citations. A redraw can preserve a known selection, but a changed note invalidates stale coordinates. A rewrite may follow edits around its target. Replacing the target itself invalidates permission to apply the proposal, even if the original text reappears.

## Conversation events

Match updates by thread, turn and item identity. A command can stream before its full record arrives. Completing its neighbor must leave that output available. A completion with no output adds no evidence that earlier text disappeared. Distinct sends can have the same text, so matching an echo to a submission requires its receipt.

Server requests belong to their originating connection and request ID. If two forms have a field with the same name, answering one leaves the other editable. A server resolution retires only the matching request. An optional question expires after two minutes of inactivity. Editing restarts that interval. Reconnecting can replace the responder but is not a user edit.

For a private title or rewrite, wait for an accepted start and a completed turn before using the final answer. Commentary alone cannot supply the result. A closed connection cannot answer for a new connection that reuses the same ID.

## Lists and preferences

An empty filtered page may still have a successor. Follow its cursor in the same vault and list, stopping on exhaustion or a repeated cursor. When two rows share a title, actions still belong to the selected conversation ID and environment. Background activity stays unread until the user visits the conversation. A conflicting read receipt needs a fresh visit because the conflicting revision may describe unseen work.

A refresh can succeed for one resource and fail for another. Keep each last successful value in its own thread, provider and environment. Reopening a view can recover pending work in that environment. Switching environments cannot transfer an old confirmation or failure.

A focused edit belongs to its field. A reload may update untouched fields, and a failed save cannot roll back another confirmed edit. A secret mapping refers to a keychain ID. Check that the selection still exists when saving so a rename or concurrent deletion cannot link an unintended secret.
