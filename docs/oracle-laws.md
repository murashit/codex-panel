# Oracle laws

These behavioral tests describe what Panel is expected to do. Read each example against the intended workflow. A linked workflow, design principle or protocol field may leave the specific outcome open. Review that choice before checking the model and the observations made by its driver.

The expandable predictions are computed from calibration inputs, falling back to the first available history. They show expected observations only. Calibration checks a deliberately wrong answer. Neither establishes what a live Obsidian or Codex instance will do. See [validation](development.md#validate-a-change) for host checks.

## Guarantees at a glance

Each statement links to the histories, predictions and limits of its model.

- [archive.export-retry](#archiveexport-retry) — After export succeeds and archive fails, the caller can report the cause and the saved note containing the conversation. Retrying preserves the user's edits. Saving again exports another copy; archive alone creates no note.
- [catalog.outstanding-resumes](#catalogoutstanding-resumes) — For each field, an outstanding resume must reflect its latest confirmed name or pin change, including clearing the name or removing the pin. Archived threads stay removed and other threads still publish.
- [catalog.replace](#catalogreplace) — Each replacement releases its own queued facts; independent publications may finish in either order. A refresh shows the source until its child is published, then selects the child. Previously identified conversations remain available during a fork, and an archive refresh must not announce the source as archived before its replacement is published. A list containing neither must not highlight another row.
- [composer.attachment-ownership](#composerattachment-ownership) — An attachment save belongs to the draft that started it. An old completion never changes a new draft or reports an error there. The current draft cannot be sent until its own save settles; it keeps later edits on either success or failure.
- [composer.citation-identity](#composercitation-identity) — Distinct captures survive rearrangement; damaged citation labels never select another source. Identical editor excerpts retain their original paragraph after reordering. Reading view keeps a known source section when the same section is selected again; a capture with uncertain provenance cannot claim another paragraph’s coordinates.
- [composer.draft-claim](#composerdraft-claim) — Sending preserves subsequent typing. An unconfirmed follow-up stays out of the next send and appears once when echoed. If the current send is refused, its text returns ahead of the new draft. A command can supply replacement text or carry the draft into its intended conversation.
- [composer.live-skills](#composerlive-skills) — Without retyping or reconnecting, an open skill picker offers the matching skills in the refreshed Codex catalog. A removed or disabled skill is no longer offered; a remaining or newly available match can be inserted.
- [connection.context-generation](#connectioncontext-generation) — An initialization retired by invalidation cannot publish status or metadata over its successor. The panel reports whether the current connection is starting, connected or failed.
- [connection.request-routing](#connectionrequest-routing) — Live panels receive logs and notifications left unhandled by the context. Exactly one willing live panel answers an inbound request, without priority among equally eligible handlers. A reply from a closed connection cannot settle a request in the replacement process, even when its ID is reused. With no claimant, command, file-change and permission approvals stay pending for Codex to replay. Other valid unclaimed requests receive a method-not-found error.
- [connection.transport-generation](#connectiontransport-generation) — Connect callers share one generation. Only its running transport can deliver, a retired initialization cannot succeed, and reconnection survives old exits.
- [conversation.activation](#conversationactivation) — Only the most recently requested open may adopt a conversation and its history. If it fails, earlier replies still cannot take its place. Successfully resumed threads remain visible in the shared list even when they are not selected.
- [conversation.archive-and-resume](#conversationarchive-and-resume) — Saving and archiving a conversation keeps its transcript in the vault and moves it to the archived list. A failed restore can be retried there. After restoration the same conversation opens with its history and accepts the next message without altering the saved note.
- [conversation.continue-after-interrupt](#conversationcontinue-after-interrupt) — A follow-up during a response steers the active turn. Interrupting it lets the same conversation accept a new message after its completion. A late completion for the old turn cannot interrupt or replace the new answer. A refused interrupt is reported without releasing the active turn.
- [conversation.reconnect](#conversationreconnect) — A reconnect preserves distinct submissions, their note references, their order and streamed text through late history and completion. After reopening a completed turn, a follow-up still appears as steering in its work details even if the initial question is missing; the initial question alone is not steering.
- [conversation.reference](#conversationreference) — Referencing another conversation attaches that conversation's recent exchange to the question sent in the current one. A failed lookup sends no question. The current conversation cannot reference itself. A different conversation with the same title can be referenced. If the target is invalid or ambiguous, Panel explains why without adding an unrelated error. The question stays editable and correcting it sends it once in the original conversation.
- [conversation.side-chat](#conversationside-chat) — A /btw question and its answer stay in their temporary conversation. Closing it leaves the parent available for the next message. Panel requests the parent’s active model, reasoning effort, service tier and permissions for the child in the vault working directory. An unconfirmed parent setting stays with the parent for its next retry. A side question from a parent in Plan mode waits for that mode; when the parent reports no mode, Panel does not invent one. Closing it while the fork is pending releases the child and leaves the parent usable. The temporary conversation stays out of saved history. Before sending the side question, Panel marks inherited history as reference only in the child conversation and adds side-chat instructions without replacing the vault’s developer instructions.
- [conversation.turn-isolation](#conversationturn-isolation) — Each resumed conversation accepts only its current turn's deltas and terminal event.
- [goals.cache-notification](#goalscache-notification) — A failed goal read reports its cause until a notification updates or clears the goal. A read that settles after the notification cannot overwrite it.
- [goals.empty-panel](#goalsempty-panel) — Submitting /goal set in an empty panel saves the objective on the newly created conversation. Opening another conversation while connection is pending keeps that conversation free of the earlier goal.
- [goals.pending-save](#goalspending-save) — A successful save closes only the editor that submitted an unchanged draft; later edits, reopened editors and failed saves keep their draft.
- [history.refresh](#historyrefresh) — A stale history page cannot publish its cursor, report an obsolete failure, or displace a live completion. Restoring overlapping history keeps a session notice in its original place between or after the surrounding answers. Answers recorded before an in-flight live completion precede it, and a subsequent successful refresh removes text no longer recorded in a retained turn. After a refresh fails, the reader can retry the older page without losing their place.
- [history.unsent-fork](#historyunsent-fork) — Before sending anything in a fork, the reader can page back through the source conversation from the chosen turn. Later source turns stay out, and reading does not create the fork.
- [inbound.child-answer](#inboundchild-answer) — Respond once to the original child request and attach the visible result to its original parent turn, including when newer work starts. A request resolved by the server disappears without a local answer; a different request pending in the same panel remains answerable on its original channel. A failed delivery is reported rather than shown as answered; a retry, or a replay after closure, can still settle the child request once.
- [inbound.concurrent-answers](#inboundconcurrent-answers) — Answering, skipping or cancelling a displayed request settles only that request once. Another open request retains its own answer and remains actionable.
- [inventory.partial-refresh](#inventorypartial-refresh) — A partial refresh shows the new inventory from the successful source and the previous inventory and error from the failed source. A successful retry updates both lists and clears the error.
- [inventory.thread-scope](#inventorythread-scope) — Each thread receives its own MCP registrations, including when another panel's overlapping read completes first. Opening the inventory again after login shows the newly authorized list, even if the server goes offline immediately after its reply. Opening the status view shows the selected thread’s providers and installed plugins, including when returning to a previously viewed thread. Thread-scoped startup failures distinguish same-named registrations in different environments, belong to the affected conversation and remain visible when an older inventory read finishes.
- [metadata.partial-refresh](#metadatapartial-refresh) — Permission choices and the usage meter update independently. A failed refresh retains that resource’s last displayed values until recovery, including every previously reported usage window. A successful read replaces the set: windows no longer reported do not linger.
- [metadata.provider-model-cache](#metadataprovider-model-cache) — Concurrent model reads return, publish and cache the catalog for each requested provider regardless of completion order. Replacing the connection stops the old catalog from publishing into the new environment.
- [receipts.conflict-retry](#receiptsconflict-retry) — A rejected read acknowledgement refreshes the unread revision without marking it read. A fresh activation may acknowledge that revision, whether it changed or not.
- [receipts.revision-ownership](#receiptsrevision-ownership) — Background activity stays unread on the server until the panel is foregrounded. Only acknowledgement of the newest revision marks it read.
- [requests.optional-deadline](#requestsoptional-deadline) — An optional question warns the reader before it times out two minutes after receipt or the last edit. A replay changes the responder, not the deadline. On timeout only the latest responder receives an empty answer, and the expired draft is discarded.
- [rewrite.editor-target](#rewriteeditor-target) — Rewrite is available for a nonblank selection in an open Markdown note. Changing or replacing the selected file or editing the target retires the proposal permanently. Surrounding edits preserve the chosen occurrence. Reopening Rewrite targets the new selection even if the previous request finishes later.
- [rewrite.generation](#rewritegeneration) — Rewrite sends the whole selected passage, with nearby context and a visible indication when context is omitted. It asks Codex to preserve Obsidian markup unless the user requests a change. An unsupported server request gets a protocol error without interrupting the rewrite. Only the current generation supplies preview and final text; failures leave no applicable proposal, explain their cause, and allow retry.
- [rpc.request-settlement](#rpcrequest-settlement) — The first reply, deadline, or disconnect settles the caller. A server error preserves the method, code and details. On success the response is adopted before subsequent notifications. The first late reply to a recent timeout is ignored; another reply to a settled request on a live transport is diagnosed. After repeated deadlines the connection can still settle a new request.
- [rpc.structured-result](#rpcstructured-result) — A private title or rewrite receives the last nonblank final answer, including an unclassified legacy answer. Commentary and partial answers never become the result, whether streamed or supplied in a completion snapshot.
- [rpc.structured-turn-settlement](#rpcstructured-turn-settlement) — Result delivery requires both an accepted start and completion before abort. Settlement disconnects exactly once and suppresses late progress.
- [runtime.intent-ownership](#runtimeintent-ownership) — After leaving and revisiting the same thread, a late response cannot settle or report an error on the new selection. Selecting even the same model again can complete with the new response.
- [runtime.pending-user-actions](#runtimepending-user-actions) — An open decision belongs to the environment and panel that presented it. Replacing the execution environment retires old navigation and confirmations and permits new actions there. Closing just the panel retires its dialog and preserves the settings page's confirmation. In the same environment, keeping or dismissing an edited fork leaves its text editable; only an explicit discard returns to its source.
- [runtime.reviewer-policy](#runtimereviewer-policy) — The shield shows the thread’s reviewer when Codex reports one, otherwise the vault default. The shield and /auto-review both request the opposite reviewer only if requirements permit it; otherwise the current selection stays in place.
- [runtime.settings-confirmation](#runtimesettings-confirmation) — An acknowledged change consumes its intent only if the connection has remained live and the latest settings still match when the caller resumes. An unconfirmed change is retried before sending. A rejected change reports the reason and is discarded. A model change that also normalizes effort is not confirmed by a snapshot matching just one field.
- [selection.editor-ownership](#selectioneditor-ownership) — Only the foreground panel paints its retained editor selection. Hiding, releasing, or closing one panel’s selection never clears the foreground selection of another.
- [selection.reading-capture](#selectionreading-capture) — A Reading-view quote survives focusing Panel and redrawing the same note. Changing or switching the note, clearing the selection or selecting across the note boundary retires it. Only a fresh selection in the current note replaces it.
- [settings.archive-row-identity](#settingsarchive-row-identity) — Same-named archived conversations remain distinguishable by ID. Restoring or confirming deletion affects only the chosen conversation, regardless of row order.
- [settings.concurrent-edits](#settingsconcurrent-edits) — Concurrent external reload and local edits to distinct preferences preserve every confirmed field in memory and storage. A rejected save reports its failure and rolls back only its own field; the user can retry it.
- [settings.details-refresh](#settingsdetails-refresh) — After a settings refresh, each section shows its last successful result and identifies its own failure, if any. Retrying updates failed sections and clears their errors.
- [settings.environment-actions](#settingsenvironment-actions) — Deleting an archived conversation requires confirmation for that conversation in its current Codex environment. Changing an unrelated preference preserves the pending confirmation. Retired archive and hook controls cannot perform actions in the replacement environment.
- [settings.focused-input](#settingsfocused-input) — Leaving a preference untouched preserves an external update. A focused preference field preserves its edited draft across external changes. Committing saves the chosen field, and reopening shows the saved value. A closed field ignores later edits.
- [settings.hook-view](#settingshook-view) — A pending hook write remains busy across reopening. A failed write reports to an open view of its own environment, never a hidden view or a replacement; it cannot settle a different environment’s pending write.
- [settings.secret-edit](#settingssecret-edit) — A corrupt mapping is recoverable. Renaming preserves the selected secret. Linking validates the selection at commit time and saves only its ID. The order of stored mappings is immaterial.
- [stream.chunk-boundaries](#streamchunk-boundaries) — Assistant, plan and tool text preserve every chunk in arrival order, without changing their established identities. Concurrent commands show only their own output in work details, even when a first chunk arrives before its start notification. Finishing one command does not mark its still-running neighbor complete.
- [stream.snapshot-identity](#streamsnapshot-identity) — A recorded message replaces a Panel send and carries its notes only when their identities match, never just because their text or order matches. Replaying history or receiving a partial completion preserves already observed messages and their sources. When paging, a previously confirmed source follows its recorded message ID; an unconfirmed source follows its own submission receipt.
- [stream.upsert](#streamupsert) — Completing a command updates its work details in place or appends a newly reported command. Neighboring commands keep their details and position. Missing final output does not erase streamed output.
- [stream.viewport](#streamviewport) — A pinned reader follows new content. A reader who has scrolled away keeps the same line in view when new content is appended or the last page of older history replaces the load-older control.
- [submission.fork-retry](#submissionfork-retry) — The first accepted turn commits one replacement fork, even after retries. Archive the unchanged source only after acceptance. If the source advanced, could not be checked, or could not be archived, keep both conversations available and explain why.
- [subscriptions.convergence](#subscriptionsconvergence) — Serialize subscription updates across activation and reset. Successful replies converge to current panel demand without extra RPCs.
- [threads.find-and-continue](#threadsfind-and-continue) — A conversation beyond the first page can be found by title or by loading another page. A failed page leaves the current rows available. Opening the result restores its history and sends the next message to that conversation. With an unsent draft in the current panel, the Threads list and Ctrl+Enter use an available panel and preserve the draft. Enter in the picker opens the result in the current panel. Choosing a row from a panel’s own toolbar opens it in that panel.
- [threads.visible-pagination](#threadsvisible-pagination) — The catalog visits each cursor once, preserves the server order of visible interactive threads and reports cycles. A pinned scan stays in the selected vault and pinned section on every page.
- [title.editor-generation](#titleeditor-generation) — A title suggestion requires an existing exchange, uses the selected conversation and stays in that row’s draft until saved. Archiving retires only that row; its late result cannot replace another editor.
- [title.generation-ownership](#titlegeneration-ownership) — A pending title belongs to its originating thread and job. A confirmed title, archive, deletion or disposal retires it, including a suggestion still waiting to publish; another thread and a newer job remain independent. An unsuccessful generation can be retried.
- [title.naming-eligibility](#titlenaming-eligibility) — Only an available conversation without a confirmed name may start automatic naming. Restoring availability does not discard its confirmed name.
- [vault.write-lock](#vaultwrite-lock) — A pending write excludes its vault only. Queued writers get a turn in order after either success or failure.
- [workspace.open-intent](#workspaceopen-intent) — Opening a thread gives focus to the originally requested panel after activation and reveal. An obsolete open must not focus a replacement, steal focus from the panel where the user started typing, or create a panel after dismissal.
- [workspace.persistent-owner](#workspacepersistent-owner) — Duplicate repair selects only panels that share a persistent thread. Prefer an attached owner, then the active leaf. Equally ranked leaves can keep either owner.
- [workspace.repair-convergence](#workspacerepair-convergence) — Repairing duplicate persistent panels leaves one owner and keeps it on the next repair. A materialized panel takes precedence over a deferred one; between attached panels the active one remains.
- [workspace.saved-layout](#workspacesaved-layout) — Restoring a saved layout displays the saved conversation or empty slot. In a live workspace one unavailable panel remains retryable without preventing use of an available panel; a closed workspace does not reopen it.

## archive.export-retry

After export succeeds and archive fails, the caller can report the cause and the saved note containing the conversation. Retrying preserves the user's edits. Saving again exports another copy; archive alone creates no note.

**Example** — After a user [saves a conversation](../README.md#manage-conversations) and archiving fails, they may edit the note. To preserve those edits, the test expects another save to create a second note and archive alone to leave just the first.

**Scope** — 8 enumerated histories. Two turns with a repeated question and one plain paragraph per message. Legacy and paginated histories, a page failure, a turn starting before or during export, and both retry actions after a user edit.

**Faults used for calibration**

- archive alone writes a second transcript
- reported export lacks the conversation
- retry overwrites the user's note

[Law and model](../tests/features/threads/workflows/thread-mutation-commands.model.ts) · [Oracle test](../tests/features/threads/workflows/thread-mutation-commands.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ mode: 'paginated', retry: 'save again' }
````

Model prediction

````text
[ { checkpoint: 'archive failed after export',
    value:
     { archiveConfirmed: false,
       messages:
        [ 'Which note needs revision?',
          'Revise the meeting minutes.',
          'Which note needs revision?',
          'Now revise the agenda.' ],
       reportsCause: true,
       result: 'failed',
       savedInChosenFolder: true } },
  { checkpoint: 'retry',
    value:
     { archiveConfirmed: true,
       editPreserved: true,
       messages:
        [ 'Which note needs revision?',
          'Revise the meeting minutes.',
          'Which note needs revision?',
          'Now revise the agenda.' ],
       noteCount: 2,
       reportedExportMatchesChoice: true,
       result: 'archived' } } ]
````

```mermaid
flowchart TD
    s0["archive failed after export"] --> s1["retry"]
```

**Case 2**

History

````text
{ mode: 'paginated', retry: 'archive only' }
````

Model prediction

````text
[ { checkpoint: 'archive failed after export',
    value:
     { archiveConfirmed: false,
       messages:
        [ 'Which note needs revision?',
          'Revise the meeting minutes.',
          'Which note needs revision?',
          'Now revise the agenda.' ],
       reportsCause: true,
       result: 'failed',
       savedInChosenFolder: true } },
  { checkpoint: 'retry',
    value:
     { archiveConfirmed: true,
       editPreserved: true,
       messages: [],
       noteCount: 1,
       reportedExportMatchesChoice: true,
       result: 'archived' } } ]
````

```mermaid
flowchart TD
    s0["archive failed after export"] --> s1["retry"]
```

</details>

## catalog.outstanding-resumes

For each field, an outstanding resume must reflect its latest confirmed name or pin change, including clearing the name or removing the pin. Archived threads stay removed and other threads still publish.

**Example** — Archive a thread while a resume is pending. The late reply must leave it archived. See [the stale resume fix](https://github.com/murashit/codex-panel/commit/cbcd83660d77d83c099a18b58af36f199675a7e2).

**Scope** — 137 enumerated histories. Two outstanding reads and up to two later facts, including a fact delivered during publication, two thread IDs.

**Faults used for calibration**

- late reply clears a confirmed pin
- caller receives the previous pin while the catalog is correct
- archived row resurrected

[Law and model](../tests/app-server/query/thread-catalog/outstanding-resumes.model.ts) · [Oracle test](../tests/app-server/query/thread-catalog/outstanding-resumes.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**archive/a/a/first reply/second reply/fact**

History

````text
{ fact: 'archive', order: [ 'first reply', 'second reply', 'fact' ], second: 'a', target: 'a' }
````

Model prediction

````text
[ { checkpoint: 'publication', value: [ 'a', 'resumed', false ] },
  { checkpoint: 'first reply', value: [ [ 'a', 'resumed', false ], [ 'b', 'listed', false ] ] },
  { checkpoint: 'publication', value: [ 'a', 'resumed', false ] },
  { checkpoint: 'second reply', value: [ [ 'a', 'resumed', false ], [ 'b', 'listed', false ] ] },
  { checkpoint: 'fact', value: [ [ 'b', 'listed', false ] ] } ]
````

```mermaid
flowchart TD
    s0["publication"] --> s1["first reply"] --> s2["publication"] --> s3["second reply"] --> s4["fact"]
```

**pin/a/a/fact/first reply/second reply**

History

````text
{ fact: 'pin', order: [ 'fact', 'first reply', 'second reply' ], second: 'a', target: 'a' }
````

Model prediction

````text
[ { checkpoint: 'fact', value: [ [ 'a', 'listed', true ], [ 'b', 'listed', false ] ] },
  { checkpoint: 'publication', value: [ 'a', 'resumed', true ] },
  { checkpoint: 'first reply', value: [ [ 'a', 'resumed', true ], [ 'b', 'listed', false ] ] },
  { checkpoint: 'publication', value: [ 'a', 'resumed', true ] },
  { checkpoint: 'second reply', value: [ [ 'a', 'resumed', true ], [ 'b', 'listed', false ] ] } ]
````

```mermaid
flowchart TD
    s0["fact"] --> s1["publication"] --> s2["first reply"] --> s3["publication"] --> s4["second reply"]
```

**pin/b/a/during publication/first reply/second reply**

History

````text
{ duringFirstReply: true, fact: 'pin', order: [ 'first reply', 'second reply' ], second: 'b', target: 'a' }
````

Model prediction

````text
[ { checkpoint: 'publication', value: [ 'a', 'resumed', true ] },
  { checkpoint: 'first reply', value: [ [ 'a', 'resumed', true ], [ 'b', 'listed', false ] ] },
  { checkpoint: 'publication', value: [ 'b', 'resumed', false ] },
  { checkpoint: 'second reply', value: [ [ 'a', 'resumed', true ], [ 'b', 'resumed', false ] ] } ]
````

```mermaid
flowchart TD
    s0["publication"] --> s1["first reply"] --> s2["publication"] --> s3["second reply"]
```

</details>

## catalog.replace

Each replacement releases its own queued facts; independent publications may finish in either order. A refresh shows the source until its child is published, then selects the child. Previously identified conversations remain available during a fork, and an archive refresh must not announce the source as archived before its replacement is published. A list containing neither must not highlight another row.

**Example** — [Which state wins](design.md#which-state-wins). During replacement the source is still a valid choice until the child is published. An empty page cannot justify selecting an unrelated row.

**Scope** — 16 enumerated histories. Two concurrent replacements, or one replacement while its source is refreshed, renamed or restored.

**Faults used for calibration**

- rename emitted twice

[Law and model](../tests/app-server/query/thread-catalog/replacement.model.ts) · [Oracle test](../tests/app-server/query/thread-catalog/replacement.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ order: [ 'finish-a', 'finish-b', 'rename-both' ] }
````

Model prediction

````text
[ { checkpoint: 'finish-a', value: [] },
  { checkpoint: 'finish-b', value: [] },
  { checkpoint: 'rename-both', value: [ 'a', 'b' ] } ]
````

```mermaid
flowchart TD
    s0["finish-a"] --> s1["finish-b"] --> s2["rename-both"]
```

</details>

## composer.attachment-ownership

An attachment save belongs to the draft that started it. An old completion never changes a new draft or reports an error there. The current draft cannot be sent until its own save settles; it keeps later edits on either success or failure.

**Example** — Start saving an [attachment](../README.md#connect-your-notes-and-codex), then return to the same thread with a fresh draft. Only a save started by that draft may hold up its send.

**Scope** — 20 enumerated histories. One transfer either side of navigation, including return to the same thread.

**Faults used for calibration**

- old save changes the pending draft text
- late transfer enables sending while the current attachment is still saving

[Law and model](../tests/features/chat/application/composer/input-attachments.model.ts) · [Oracle test](../tests/features/chat/application/composer/input-attachments.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ current: 'saved', outcome: 'resolved', threadId: 'another-thread' }
````

Model prediction

````text
[ { checkpoint: 'old transfer', value: [ [], true ] },
  { checkpoint: 'draft before current save', value: [ true, [] ] },
  { checkpoint: 'current transfer',
    value:
     [ [ { kind: 'image',
           marker: '![[Codex Attachments/current.png]]',
           name: 'current',
           path: 'Codex Attachments/current.png' } ],
       'Current draft\n![[Codex Attachments/current.png]]',
       false,
       [] ] } ]
````

```mermaid
flowchart TD
    s0["old transfer"] --> s1["draft before current save"] --> s2["current transfer"]
```

</details>

## composer.citation-identity

Distinct captures survive rearrangement; damaged citation labels never select another source. Identical editor excerpts retain their original paragraph after reordering. Reading view keeps a known source section when the same section is selected again; a capture with uncertain provenance cannot claim another paragraph’s coordinates.

**Example** — Capture the same words in two paragraphs using [@selection](../README.md#connect-your-notes-and-codex). Swapping the excerpts must swap their citations even though the text is identical.

**Scope** — Generated histories, 100 draws per campaign plus fixed and constructed cases. Two to six excerpts from one note, a second note with the same name, and identical text selected in two editor paragraphs and in Reading view.

**Faults used for calibration**

- earlier excerpt mistaken for later capture

[Law and model](../tests/features/chat/application/composer/selection-context.model.ts) · [Oracle test](../tests/features/chat/application/composer/selection-context.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**shortest first**

History

````text
{ endings: [ '', '"bar' ], prefix: 'foo' }
````

Model prediction

````text
[ { checkpoint: 'selected sources in sent message',
    value:
     { excerpts: [ { path: 'Note.md', text: 'foo"bar' }, { path: 'Note.md', text: 'foo' } ],
       paths: [ 'Note.md' ] } },
  { checkpoint: 'matches',
    value:
     [ { path: 'Other/Note.md', text: 'foo' },
       { path: 'Note.md', text: 'foo"bar' },
       { path: 'Note.md', text: 'foo' } ] } ]
````

```mermaid
flowchart TD
    s0["selected sources in sent message"] --> s1["matches"]
```

</details>

## composer.draft-claim

Sending preserves subsequent typing. An unconfirmed follow-up stays out of the next send and appears once when echoed. If the current send is refused, its text returns ahead of the new draft. A command can supply replacement text or carry the draft into its intended conversation.

**Example** — Type B while sending A. [Preserving edits during submission](https://github.com/murashit/codex-panel/commit/fa211370f24fac7c54309b0c95ca259263216564) means acceptance leaves B alone. On refusal the test puts A ahead of B to retain typing order.

**Scope** — 14 enumerated histories. Two overlapping claims, accepted or refused sends, /goal edit, /rollback, and /resume opening the intended or a different conversation.

**Faults used for calibration**

- old claim clears newer draft
- old claim restores text while the newer claim still owns the draft

[Law and model](../tests/features/chat/application/composer/input.model.ts) · [Oracle test](../tests/features/chat/application/composer/input.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'accepted'
````

Model prediction

````text
[ { checkpoint: 'claim', value: [ 'first message', '' ] },
  { checkpoint: 'next', value: 'next message' },
  { checkpoint: 'exclusive claim', value: { draft: '', duplicateRefused: true } },
  { checkpoint: 'settled', value: 'later message' },
  { checkpoint: 'next send', value: 'later message' } ]
````

```mermaid
flowchart TD
    s0["claim"] --> s1["next"] --> s2["exclusive claim"] --> s3["settled"] --> s4["next send"]
```

</details>

## composer.live-skills

Without retyping or reconnecting, an open skill picker offers the matching skills in the refreshed Codex catalog. A removed or disabled skill is no longer offered; a remaining or newly available match can be inserted.

**Example** — The [skills/changed notification](../src/generated/app-server/v2/SkillsChangedNotification.ts) invalidates cached metadata. The open picker should reflect the refreshed enabled flags without another keystroke.

**Scope** — 5 enumerated histories. One catalog change while a matching prefix is typed. Choice order and rendering are not prescribed.

**Faults used for calibration**

- open picker stays on the old skill list
- a disabled skill still looks selectable

[Law and model](../tests/skill-suggestions.model.ts) · [Oracle test](../tests/skill-suggestions.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'already matching'
````

Model prediction

````text
[ { checkpoint: 'before notification', value: [ '$oracle-first' ] },
  { checkpoint: 'after notification', value: [ '$oracle-first', '$oracle-next' ] },
  { checkpoint: 'composer after choosing an available match', value: 'Use $oracle-next' } ]
````

```mermaid
flowchart TD
    s0["before notification"] --> s1["after notification"] --> s2["composer after choosing an available match"]
```

**Case 3**

History

````text
'disable a match'
````

Model prediction

````text
[ { checkpoint: 'before notification', value: [ '$oracle-first', '$oracle-next' ] },
  { checkpoint: 'after notification', value: [ '$oracle-next' ] },
  { checkpoint: 'composer after choosing an available match', value: 'Use $oracle-next' } ]
````

```mermaid
flowchart TD
    s0["before notification"] --> s1["after notification"] --> s2["composer after choosing an available match"]
```

</details>

## connection.context-generation

An initialization retired by invalidation cannot publish status or metadata over its successor. The panel reports whether the current connection is starting, connected or failed.

**Example** — [Which state wins](design.md#which-state-wins). If the old connection finishes initializing after replacement, the status still describes the new connection.

**Scope** — 8 enumerated histories. Both settlement orders and success or failure for each context.

**Faults used for calibration**

- retired context replaces metadata

[Law and model](../tests/features/chat/application/connection/connection-coordinator.model.ts) · [Oracle test](../tests/features/chat/application/connection/connection-coordinator.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ currentFails: false, currentFirst: true, obsoleteFails: false }
````

Model prediction

````text
[ { checkpoint: 'current', value: { home: '/current', status: 'connected' } },
  { checkpoint: 'obsolete', value: { home: '/current', status: 'connected' } } ]
````

```mermaid
flowchart TD
    s0["current"] --> s1["obsolete"]
```

</details>

## connection.request-routing

Live panels receive logs and notifications left unhandled by the context. Exactly one willing live panel answers an inbound request, without priority among equally eligible handlers. A reply from a closed connection cannot settle a request in the replacement process, even when its ID is reused. With no claimant, command, file-change and permission approvals stay pending for Codex to replay. Other valid unclaimed requests receive a method-not-found error.

**Example** — Close the only panel that can answer. [Retaining approvals](https://github.com/murashit/codex-panel/commit/c76bf3a682f61ed6d398a01568055a4f7023d60a) assumes Codex can replay them. The test expects an error for other unclaimed requests so the caller can finish.

**Scope** — 6 enumerated histories. Two claimants in both connection and disconnect orders, followed by replay to a new claimant. One reconnect reuses a request ID. The outcome is fixed when zero or one handler can claim the request.

**Faults used for calibration**

- both claimants answer

[Law and model](../tests/app-server/connection/context-connection.model.ts) · [Oracle test](../tests/app-server/connection/context-connection.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ lastFirst: true, reverse: true }
````

Model prediction

````text
[ { checkpoint: 'live panel deliveries',
    value: { a: [ 'thread/name/updated', 'runtime message' ], b: [ 'thread/name/updated', 'runtime message' ] } },
  { checkpoint: 'response', value: 'one live claimant' },
  { checkpoint: 'live panel deliveries',
    value: { a: [], b: [ 'thread/name/updated', 'runtime message' ] } },
  { checkpoint: 'response', value: [ { answers: { note: { answers: [ 'b' ] } } } ] },
  { checkpoint: 'live panel deliveries', value: { a: [], b: [] } },
  { checkpoint: 'response', value: [ { code: -32601 } ] },
  { checkpoint: 'approvals without a claimant', value: [] },
  { checkpoint: 'replayed approvals',
    value: [ { decision: 'decline' }, { decision: 'decline' }, { permissions: {}, scope: 'turn' } ] } ]
````

```mermaid
flowchart TD
    s0["live panel deliveries"] --> s1["response"] --> s2["live panel deliveries"] --> s3["response"] --> s4["live panel deliveries"] --> s5["response"] --> s6["approvals without a claimant"] --> s7["replayed approvals"]
```

</details>

## connection.transport-generation

Connect callers share one generation. Only its running transport can deliver, a retired initialization cannot succeed, and reconnection survives old exits.

**Example** — [Which state wins](design.md#which-state-wins). After reconnecting, an exit from the previous process cannot disconnect the current transport.

**Scope** — Generated histories, 200 draws per campaign plus fixed and constructed cases. Up to sixty events with immediate, microtask and whole-turn boundaries.

**Faults used for calibration**

- active generation stopped and its notification lost
- only the first caller receives the successful initialization
- obsolete initialization accepted

[Law and model](../tests/app-server/connection/connection-manager.model.ts) · [Oracle test](../tests/app-server/connection/connection-manager.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**notification after reconnection**

History

````text
[ { kind: 'connect', slot: 0 },
  { kind: 'disconnect', slot: 0 },
  { kind: 'connect', slot: 0 },
  { join: false, kind: 'ready', retire: 'never', slot: 1 },
  { kind: 'notify', slot: 0 },
  { kind: 'notify', slot: 1 } ]
````

Model prediction

````text
[ { checkpoint: 'boundary',
    value:
     { addedByDuplicate: 0,
       current: 'none',
       deliveryDelta: 0,
       generation: 1,
       interruptedRequest: null,
       live: 1,
       running: false } },
  { checkpoint: 'boundary',
    value:
     { addedByDuplicate: 0,
       current: 'none',
       deliveryDelta: 0,
       generation: 1,
       interruptedRequest: null,
       live: 0,
       running: true } },
  { checkpoint: 'boundary',
    value:
     { addedByDuplicate: 0,
       current: 'none',
       deliveryDelta: 0,
       generation: 2,
       interruptedRequest: null,
       live: 1,
       running: false } },
  { checkpoint: 'boundary',
    value:
     { addedByDuplicate: 0,
       current: 'latest',
       deliveryDelta: 0,
       generation: 2,
       interruptedRequest: null,
       live: 1,
       running: true } },
  { checkpoint: 'boundary',
    value:
     { addedByDuplicate: 0,
       current: 'latest',
       deliveryDelta: 0,
       generation: 2,
       interruptedRequest: null,
       live: 1,
       running: false } },
  { checkpoint: 'boundary',
    value:
     { addedByDuplicate: 0,
       current: 'latest',
       deliveryDelta: 1,
       generation: 2,
       interruptedRequest: null,
       live: 1,
       running: true } },
  { checkpoint: 'callers', value: [ 'stale', 'stale', '/tmp/connection-2', '/tmp/connection-2' ] },
  { checkpoint: 'recovered',
    value:
     [ { codexHome: '/tmp/recovered', platformFamily: 'unix', platformOs: 'linux', userAgent: 'panel-runtime' },
       true,
       true,
       true,
       true,
       0 ] },
  { checkpoint: 'closed during delivery', value: { handled: true, logsAfterClose: 0 } },
  { checkpoint: 'closed', value: 0 } ]
````

```mermaid
flowchart TD
    s0["boundary"] --> s1["boundary"] --> s2["boundary"] --> s3["boundary"] --> s4["boundary"] --> s5["boundary"] --> s6["callers"] --> s7["recovered"] --> s8["closed during delivery"] --> s9["closed"]
```

**disconnect between initialization continuations**

History

````text
[ { kind: 'connect', slot: 0 }, { join: false, kind: 'ready', retire: 'microtask', slot: 0 } ]
````

Model prediction

````text
[ { checkpoint: 'boundary',
    value:
     { addedByDuplicate: 0,
       current: 'none',
       deliveryDelta: 0,
       generation: 1,
       interruptedRequest: null,
       live: 1,
       running: false } },
  { checkpoint: 'boundary',
    value:
     { addedByDuplicate: 0,
       current: 'none',
       deliveryDelta: 0,
       generation: 1,
       interruptedRequest: null,
       live: 0,
       running: true } },
  { checkpoint: 'callers', value: [ 'stale', 'stale' ] },
  { checkpoint: 'recovered',
    value:
     [ { codexHome: '/tmp/recovered', platformFamily: 'unix', platformOs: 'linux', userAgent: 'panel-runtime' },
       true,
       true,
       true,
       true,
       0 ] },
  { checkpoint: 'closed during delivery', value: { handled: true, logsAfterClose: 0 } },
  { checkpoint: 'closed', value: 0 } ]
````

```mermaid
flowchart TD
    s0["boundary"] --> s1["boundary"] --> s2["callers"] --> s3["recovered"] --> s4["closed during delivery"] --> s5["closed"]
```

</details>

## conversation.activation

Only the most recently requested open may adopt a conversation and its history. If it fails, earlier replies still cannot take its place. Successfully resumed threads remain visible in the shared list even when they are not selected.

**Example** — [Which state wins](design.md#which-state-wins). Open A then B. If B fails and A succeeds late, A can appear in the list without taking over the panel.

**Scope** — Generated histories, 200 draws per campaign plus fixed and constructed cases. Two to eight overlapping selections with reordered successes and failures.

**Faults used for calibration**

- older selection overwrites the newer history

[Law and model](../tests/features/chat/application/threads/activation.model.ts) · [Oracle test](../tests/features/chat/application/threads/activation.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**return to A with an earlier A outstanding**

History

````text
{ choices: [ { fail: false, thread: 'a-0' }, { fail: true, thread: 'b-1' }, { fail: false, thread: 'a-0' } ],
  order: [ 2, 1, 0 ] }
````

Model prediction

````text
[ { checkpoint: 'reply', value: [ true, 'a-0', [ 'reply-2' ], [ 'a-0' ] ] },
  { checkpoint: 'reply', value: [ false, 'a-0', [ 'reply-2' ], [ 'a-0' ] ] },
  { checkpoint: 'reply', value: [ false, 'a-0', [ 'reply-2' ], [ 'a-0' ] ] },
  { checkpoint: 'join and focus', value: [ true, true ] },
  { checkpoint: 'reopen selected thread', value: true } ]
````

```mermaid
flowchart TD
    s0["reply"] --> s1["reply"] --> s2["reply"] --> s3["join and focus"] --> s4["reopen selected thread"]
```

</details>

## conversation.archive-and-resume

Saving and archiving a conversation keeps its transcript in the vault and moves it to the archived list. A failed restore can be retried there. After restoration the same conversation opens with its history and accepts the next message without altering the saved note.

**Example** — [Restore an archived thread](../README.md#manage-conversations) and continue it. The next send goes to the restored ID and leaves the saved note unchanged.

**Scope** — 2 enumerated histories. One question and answer, each a plain paragraph. One named conversation, one unrelated conversation, and either an immediate successful restore or one failed restore followed by a retry.

**Faults used for calibration**

- the note repeats the exchange
- restoring opens a different conversation

[Law and model](../tests/archive-conversation.model.ts) · [Oracle test](../tests/archive-conversation.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'restore immediately'
````

Model prediction

````text
[ { checkpoint: 'saved and archived',
    value:
     { active: [ 'Unrelated' ],
       archived: [ 'Research' ],
       messages: [ 'Which notebook?', 'The blue notebook.' ],
       noteCount: 1 } },
  { checkpoint: 'restored', value: { active: [ 'Research', 'Unrelated' ], archived: [] } },
  { checkpoint: 'continue research',
    value:
     { nextSend: [ [ 'research', 'Continue research' ] ],
       previousAnswer: true,
       savedNotePreserved: true,
       thread: 'research' } } ]
````

```mermaid
flowchart TD
    s0["saved and archived"] --> s1["restored"] --> s2["continue research"]
```

**Case 2**

History

````text
'retry restore'
````

Model prediction

````text
[ { checkpoint: 'saved and archived',
    value:
     { active: [ 'Unrelated' ],
       archived: [ 'Research' ],
       messages: [ 'Which notebook?', 'The blue notebook.' ],
       noteCount: 1 } },
  { checkpoint: 'restore refused',
    value: { active: [ 'Unrelated' ], archived: [ 'Research' ], retryAvailable: true } },
  { checkpoint: 'restored', value: { active: [ 'Research', 'Unrelated' ], archived: [] } },
  { checkpoint: 'continue research',
    value:
     { nextSend: [ [ 'research', 'Continue research' ] ],
       previousAnswer: true,
       savedNotePreserved: true,
       thread: 'research' } } ]
````

```mermaid
flowchart TD
    s0["saved and archived"] --> s1["restore refused"] --> s2["restored"] --> s3["continue research"]
```

</details>

## conversation.continue-after-interrupt

A follow-up during a response steers the active turn. Interrupting it lets the same conversation accept a new message after its completion. A late completion for the old turn cannot interrupt or replace the new answer. A refused interrupt is reported without releasing the active turn.

**Example** — [Work with Codex in Obsidian](../README.md#work-with-codex-in-obsidian). Once a new answer starts, a second completion of the interrupted turn cannot stop it.

**Scope** — 6 enumerated histories. One open conversation, two turns and one additional completion for the interrupted turn delivered before or after the new answer; optionally an interrupt refusal before a successful retry.

**Faults used for calibration**

- a refused interrupt gives no explanation
- the interrupted turn finishes the next response

[Law and model](../tests/interrupted-conversation.model.ts) · [Oracle test](../tests/interrupted-conversation.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ lateFirst: true, web: false }
````

Model prediction

````text
[ { checkpoint: 'follow-up in the conversation', value: { shown: true, updateFailed: false } },
  { checkpoint: 'interrupt requested',
    value:
     { busy: true,
       commands:
        [ [ 'send', 'research', 'First question', false ],
          [ 'steer', 'research', 'turn-1', { hasArticle: false, hasDetail: true } ],
          [ 'interrupt', 'research', 'turn-1' ] ] } },
  { checkpoint: 'interrupted', value: false },
  { checkpoint: 'new message',
    value: { canInterrupt: true, destination: [ 'send', 'research', 'Next question', false ] } },
  { checkpoint: 'streaming new response',
    value: { busy: true, currentPreview: true, obsoletePreview: false } },
  { checkpoint: 'first delivery', value: { busy: true, currentResponse: false, obsoleteResponse: false } },
  { checkpoint: 'both delivered', value: { busy: false, currentResponse: true, obsoleteResponse: false } } ]
````

```mermaid
flowchart TD
    s0["follow-up in the conversation"] --> s1["interrupt requested"] --> s2["interrupted"] --> s3["new message"] --> s4["streaming new response"] --> s5["first delivery"] --> s6["both delivered"]
```

**Case 5**

History

````text
{ lateFirst: false, refusal: true, web: false }
````

Model prediction

````text
[ { checkpoint: 'follow-up in the conversation', value: { shown: true, updateFailed: false } },
  { checkpoint: 'interrupt refused', value: { busy: true, explained: true, retryable: true } },
  { checkpoint: 'interrupt requested',
    value:
     { busy: true,
       commands:
        [ [ 'send', 'research', 'First question', false ],
          [ 'steer', 'research', 'turn-1', { hasArticle: false, hasDetail: true } ],
          [ 'interrupt', 'research', 'turn-1' ],
          [ 'interrupt', 'research', 'turn-1' ] ] } },
  { checkpoint: 'interrupted', value: false },
  { checkpoint: 'new message',
    value: { canInterrupt: true, destination: [ 'send', 'research', 'Next question', false ] } },
  { checkpoint: 'streaming new response',
    value: { busy: true, currentPreview: true, obsoletePreview: false } },
  { checkpoint: 'first delivery', value: { busy: false, currentResponse: true, obsoleteResponse: false } },
  { checkpoint: 'both delivered', value: { busy: false, currentResponse: true, obsoleteResponse: false } } ]
````

```mermaid
flowchart TD
    s0["follow-up in the conversation"] --> s1["interrupt refused"] --> s2["interrupt requested"] --> s3["interrupted"] --> s4["new message"] --> s5["streaming new response"] --> s6["first delivery"] --> s7["both delivered"]
```

</details>

## conversation.reconnect

A reconnect preserves distinct submissions, their note references, their order and streamed text through late history and completion. After reopening a completed turn, a follow-up still appears as steering in its work details even if the initial question is missing; the initial question alone is not steering.

**Example** — Two equal sends remain distinct on reconnect. An echo can replace only the matching send. See [#386](https://github.com/murashit/codex-panel/pull/386) and [#387](https://github.com/murashit/codex-panel/pull/387).

**Scope** — 14 enumerated histories. Two equal-text submissions, separate item receipts and completion summaries, partial then complete history on reconnect, the same dialogue opened in another conversation, and a fresh panel with only one of the two submissions visible in completed history.

**Faults used for calibration**

- the first visible response-time follow-up is mistaken for the opening question
- equal-text submissions incorrectly coalesced
- submitted prompt loses its note reference on canonical acknowledgement

[Law and model](../tests/features/chat/application/threads/conversation-lifecycle.model.ts) · [Oracle test](../tests/features/chat/application/threads/conversation-lifecycle.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**history then refresh, start notification late**

History

````text
{ announceFirst: false, firstReceipt: 'history', firstSettlement: 'refresh' }
````

Model prediction

````text
[ { checkpoint: 'submitted',
    value: [ { files: [ 'Projects/Design.md' ], speaker: 'user', text: 'Repeat' } ] },
  { checkpoint: 'first receipt',
    value:
     [ { files: [], speaker: 'user', text: 'Repeat' },
       { files: [ 'Projects/Design.md' ], speaker: 'user', text: 'Repeat' },
       { files: [], speaker: 'assistant', text: 'Summary' } ] },
  { checkpoint: 'both receipts',
    value:
     [ { files: [], speaker: 'user', text: 'Repeat' },
       { files: [ 'Projects/Design.md' ], speaker: 'user', text: 'Repeat' },
       { files: [], speaker: 'assistant', text: 'Summary' } ] },
  { checkpoint: 'streaming',
    value:
     [ { files: [], speaker: 'user', text: 'Repeat' },
       { files: [ 'Projects/Design.md' ], speaker: 'user', text: 'Repeat' },
       { files: [], speaker: 'assistant', text: 'Summary' },
       { files: [], speaker: 'assistant', text: 'A' } ] },
  { checkpoint: 'disconnected',
    value:
     [ { files: [], speaker: 'user', text: 'Repeat' },
       { files: [ 'Projects/Design.md' ], speaker: 'user', text: 'Repeat' },
       { files: [], speaker: 'assistant', text: 'Summary' },
       { files: [], speaker: 'assistant', text: 'A' } ] },
  { checkpoint: 'restored', value: true },
  { checkpoint: 'older page available on restore', value: true },
  { checkpoint: 'obsolete read',
    value:
     { loading: true,
       rows:
        [ { files: [], speaker: 'user', text: 'Repeat' },
          { files: [ 'Projects/Design.md' ], speaker: 'user', text: 'Repeat' },
          { files: [], speaker: 'assistant', text: 'Summary' },
          { files: [], speaker: 'assistant', text: 'A' } ] } },
  { checkpoint: 'first settlement',
    value:
     { active: 'turn',
       rows:
        [ { files: [], speaker: 'user', text: 'Repeat' },
          { files: [ 'Projects/Design.md' ], speaker: 'user', text: 'Repeat' },
          { files: [], speaker: 'assistant', text: 'Summary' },
          { files: [], speaker: 'assistant', text: 'AB' } ] } },
  { checkpoint: 'settled',
    value:
     { active: null,
       rows:
        [ { files: [], speaker: 'user', text: 'Repeat' },
          { files: [ 'Projects/Design.md' ], speaker: 'user', text: 'Repeat' },
          { files: [], speaker: 'assistant', text: 'Summary' },
          { files: [], speaker: 'assistant', text: 'AB' } ] } },
  { checkpoint: 'older page after reconnect',
    value:
     [ { files: [], speaker: 'assistant', text: 'Earlier answer' },
       { files: [], speaker: 'user', text: 'Repeat' },
       { files: [ 'Projects/Design.md' ], speaker: 'user', text: 'Repeat' },
       { files: [], speaker: 'assistant', text: 'Summary' },
       { files: [], speaker: 'assistant', text: 'AB' } ] } ]
````

```mermaid
flowchart TD
    s0["submitted"] --> s1["first receipt"] --> s2["both receipts"] --> s3["streaming"] --> s4["disconnected"] --> s5["restored"] --> s6["older page available on restore"] --> s7["obsolete read"] --> s8["first settlement"] --> s9["settled"] --> s10["older page after reconnect"]
```

**only the follow-up is confirmed before disconnect**

History

````text
'only the follow-up is confirmed before disconnect'
````

Model prediction

````text
[ { checkpoint: 'before reconnect', value: [ [ 'First/Target.md' ], [ 'Second/Target.md' ] ] },
  { checkpoint: 'after reading a partial history', value: [ [ 'Second/Target.md' ] ] },
  { checkpoint: 'after opening the conversation again',
    value: [ [ 'First/Target.md' ], [ 'Second/Target.md' ] ] },
  { checkpoint: 'matching text in another conversation', value: [ [], [] ] },
  { checkpoint: 'steering in reopened work details', value: [ 'Inspect [[Target]]' ] } ]
````

```mermaid
flowchart TD
    s0["before reconnect"] --> s1["after reading a partial history"] --> s2["after opening the conversation again"] --> s3["matching text in another conversation"] --> s4["steering in reopened work details"]
```

</details>

## conversation.reference

Referencing another conversation attaches that conversation's recent exchange to the question sent in the current one. A failed lookup sends no question. The current conversation cannot reference itself. A different conversation with the same title can be referenced. If the target is invalid or ambiguous, Panel explains why without adding an unrelated error. The question stays editable and correcting it sends it once in the original conversation.

**Example** — [Work with Codex in Obsidian](../README.md#work-with-codex-in-obsidian). An ambiguous /refer target needs a correction before sending. A unique different thread with the same title as the current one is valid.

**Scope** — 13 enumerated histories. The current conversation and up to two reference candidates. Reads the recent page, including a partial page. A failed read, an empty conversation, or a lost connection leaves the current question unsent.

**Faults used for calibration**

- a failed lookup sends an ungrounded question
- referencing the current conversation sends the question back to itself

[Law and model](../tests/features/chat/application/submission/thread-reference.model.ts) · [Oracle test](../tests/features/chat/application/submission/thread-reference.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 3**

History

````text
'unavailable'
````

Model prediction

````text
[ { checkpoint: 'read from', value: [ 'B' ] },
  { checkpoint: 'sent from current conversation', value: [] },
  { checkpoint: 'visible question cites Research', value: false },
  { checkpoint: 'lookup failure explained', value: true },
  { checkpoint: 'submission completed', value: true },
  { checkpoint: 'open conversation', value: 'A' } ]
````

```mermaid
flowchart TD
    s0["read from"] --> s1["sent from current conversation"] --> s2["visible question cites Research"] --> s3["lookup failure explained"] --> s4["submission completed"] --> s5["open conversation"]
```

**Case 13**

History

````text
'correct a reference to the current conversation'
````

Model prediction

````text
[ { checkpoint: 'unresolved reference',
    value: { draft: '/refer Current Use that decision', explained: true, reads: 0, sends: 0 } },
  { checkpoint: 'corrected question',
    value:
     { attached: true, destinations: [ 'A' ], draft: '', question: true, reads: [ 'B' ], references: [ 'B' ] } } ]
````

```mermaid
flowchart TD
    s0["unresolved reference"] --> s1["corrected question"]
```

</details>

## conversation.side-chat

A /btw question and its answer stay in their temporary conversation. Closing it leaves the parent available for the next message. Panel requests the parent’s active model, reasoning effort, service tier and permissions for the child in the vault working directory. An unconfirmed parent setting stays with the parent for its next retry. A side question from a parent in Plan mode waits for that mode; when the parent reports no mode, Panel does not invent one. Closing it while the fork is pending releases the child and leaves the parent usable. The temporary conversation stays out of saved history. Before sending the side question, Panel marks inherited history as reference only in the child conversation and adds side-chat instructions without replacing the vault’s developer instructions.

**Example** — [Work with Codex in Obsidian](../README.md#work-with-codex-in-obsidian). Closing /btw during preparation must leave the next send on the parent, without a saved side conversation.

**Scope** — 6 enumerated histories. One parent and one temporary fork, with a child notification before or after the parent's next answer, closure while the server is preparing the fork, a parent model change that Codex could not confirm, or a side question awaiting Plan mode confirmation. The driver observes the boundary delivered to Codex, not how a model follows it.

**Faults used for calibration**

- the child switches to the default model although the parent selected another
- the child sends the question before Plan mode takes effect
- a pending parent-only setting is retried against the child
- the side question is sent while the boundary is pending
- a child reply appears in the parent

[Law and model](../tests/side-chat.model.ts) · [Oracle test](../tests/side-chat.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'late child before parent reply'
````

Model prediction

````text
[ { checkpoint: 'side conversation access',
    value:
     { approval: 'on-request',
       cwd: '/vault',
       effort: 'high',
       hasSideChatBoundary: true,
       inheritsVaultInstructions: true,
       model: 'research-model',
       permission: 'research',
       reviewer: 'auto_review',
       tier: 'fast' } },
  { checkpoint: 'side setup before sending',
    value: { boundary: 'marks inherited history as reference', destination: 'child', sent: false } },
  { checkpoint: 'side answer',
    value: { childShowsAnswer: true, parentShowsSideAnswer: false, parentThread: 'parent' } },
  { checkpoint: 'after the first late delivery',
    value: { parentAnswer: false, sideAnswer: false, waitingForParent: true } },
  { checkpoint: 'continue in parent',
    value:
     { childModeChanges: [],
       destinations: [ [ 'child', 'Side question' ], [ 'parent', 'Continue the original' ] ],
       ephemeralFork: true,
       parentAnswer: true,
       savedThreads: [ 'parent' ],
       sideTextInParent: false } } ]
````

```mermaid
flowchart TD
    s0["side conversation access"] --> s1["side setup before sending"] --> s2["side answer"] --> s3["after the first late delivery"] --> s4["continue in parent"]
```

**Case 5**

History

````text
'unconfirmed parent model'
````

Model prediction

````text
[ { checkpoint: 'side conversation access',
    value:
     { approval: 'on-request',
       cwd: '/vault',
       effort: 'high',
       hasSideChatBoundary: true,
       inheritsVaultInstructions: true,
       model: 'research-model',
       permission: 'research',
       reviewer: 'auto_review',
       tier: 'fast' } },
  { checkpoint: 'unconfirmed model after the child sends',
    value:
     { changes: [ [ 'parent', 'next-model' ], [ 'parent', 'next-model' ] ],
       parentStillWaitingForConfirmation: true,
       sideSent: true } } ]
````

```mermaid
flowchart TD
    s0["side conversation access"] --> s1["unconfirmed model after the child sends"]
```

**Case 6**

History

````text
'side question in plan mode'
````

Model prediction

````text
[ { checkpoint: 'side conversation access',
    value:
     { approval: 'on-request',
       cwd: '/vault',
       effort: 'high',
       hasSideChatBoundary: true,
       inheritsVaultInstructions: true,
       model: 'research-model',
       permission: 'research',
       reviewer: 'auto_review',
       tier: 'fast' } },
  { checkpoint: 'pending child plan confirmation',
    value: { requested: [ [ 'child', 'plan' ] ], sent: false } },
  { checkpoint: 'child question after plan confirmation', value: [ [ 'child', 'Side question' ] ] } ]
````

```mermaid
flowchart TD
    s0["side conversation access"] --> s1["pending child plan confirmation"] --> s2["child question after plan confirmation"]
```

</details>

## conversation.turn-isolation

Each resumed conversation accepts only its current turn's deltas and terminal event.

**Example** — A [turn completion](../src/generated/app-server/v2/TurnCompletedNotification.ts) identifies its thread and turn. A late completion from A cannot finish the turn running in B.

**Scope** — Generated histories, 100 draws per campaign plus fixed and constructed cases. Two thread IDs, at most eight resumes and ten deliveries per visit.

**Faults used for calibration**

- stale completion closes the current turn

[Law and model](../tests/features/chat/application/state/turn-scope.model.ts) · [Oracle test](../tests/features/chat/application/state/turn-scope.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**late completion after switching**

History

````text
[ { deliveries: [], thread: 'a' },
  { deliveries:
     [ { age: 0, kind: 'delta' },
       { age: 1, kind: 'delta' },
       { age: 1, kind: 'complete' },
       { age: 0, kind: 'complete' } ],
    thread: 'b' } ]
````

Model prediction

````text
[ { checkpoint: 'resume', value: { rows: [], running: true, thread: 'a', turn: 'turn-0' } },
  { checkpoint: 'resume', value: { rows: [], running: true, thread: 'b', turn: 'turn-1' } },
  { checkpoint: 'delivery',
    value: { rows: [ [ '0', 'turn-1' ] ], running: true, thread: 'b', turn: 'turn-1' } },
  { checkpoint: 'delivery',
    value: { rows: [ [ '0', 'turn-1' ] ], running: true, thread: 'b', turn: 'turn-1' } },
  { checkpoint: 'delivery',
    value: { rows: [ [ '0', 'turn-1' ] ], running: true, thread: 'b', turn: 'turn-1' } },
  { checkpoint: 'delivery',
    value: { rows: [ [ '0', 'turn-1' ] ], running: false, thread: 'b', turn: null } } ]
````

```mermaid
flowchart TD
    s0["resume"] --> s1["resume"] --> s2["delivery"] --> s3["delivery"] --> s4["delivery"] --> s5["delivery"]
```

</details>

## goals.cache-notification

A failed goal read reports its cause until a notification updates or clears the goal. A read that settles after the notification cannot overwrite it.

**Example** — [Which state wins](design.md#which-state-wins). A goal cleared by notification stays cleared even if a pending read returns the old objective.

**Scope** — 6 enumerated histories. Update or clear around a failed read, or before a successful late read.

**Faults used for calibration**

- a failed goal read appears to mean there is no goal
- late read resurrects prior goal

[Law and model](../tests/app-server/query/thread-goal-queries.model.ts) · [Oracle test](../tests/app-server/query/thread-goal-queries.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ notification: 'updated', read: 'resolves late' }
````

Model prediction

````text
[ { checkpoint: 'neighbor read', value: 'Neighboring conversation' },
  { checkpoint: 'settled',
    value:
     [ { objective: 'Current notification',
         status: 'active',
         threadId: 'thread',
         timeUsedSeconds: 0,
         tokenBudget: null,
         tokensUsed: 0 },
       [ { objective: 'Current notification',
           status: 'active',
           threadId: 'thread',
           timeUsedSeconds: 0,
           tokenBudget: null,
           tokensUsed: 0 },
         null ] ] },
  { checkpoint: 'goal changes before closing', value: [ 'Current notification', 'cleared' ] } ]
````

```mermaid
flowchart TD
    s0["neighbor read"] --> s1["settled"] --> s2["goal changes before closing"]
```

**Case 3**

History

````text
{ notification: 'updated', read: 'fails first' }
````

Model prediction

````text
[ { checkpoint: 'read failed before notification', value: [ null, 'goal unavailable' ] },
  { checkpoint: 'neighbor read', value: 'Neighboring conversation' },
  { checkpoint: 'settled',
    value:
     [ { objective: 'Current notification',
         status: 'active',
         threadId: 'thread',
         timeUsedSeconds: 0,
         tokenBudget: null,
         tokensUsed: 0 },
       [ { objective: 'Current notification',
           status: 'active',
           threadId: 'thread',
           timeUsedSeconds: 0,
           tokenBudget: null,
           tokensUsed: 0 },
         null ] ] },
  { checkpoint: 'goal changes before closing', value: [ 'Current notification', 'cleared' ] } ]
````

```mermaid
flowchart TD
    s0["read failed before notification"] --> s1["neighbor read"] --> s2["settled"] --> s3["goal changes before closing"]
```

</details>

## goals.empty-panel

Submitting /goal set in an empty panel saves the objective on the newly created conversation. Opening another conversation while connection is pending keeps that conversation free of the earlier goal.

**Example** — Set a [goal](../README.md#work-with-codex-in-obsidian) before connecting. A thread created for that goal may adopt it. Opening an existing conversation in the meantime does not authorize changing its goal.

**Scope** — 2 enumerated histories. One pending connection, one objective, with or without navigation before initialization.

**Faults used for calibration**

- a goal follows navigation into another conversation

[Law and model](../tests/conversation-goal.model.ts) · [Oracle test](../tests/conversation-goal.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 2**

History

````text
'open another conversation'
````

Model prediction

````text
[ { checkpoint: 'after connecting',
    value: { created: 0, goals: [], thread: 'other', visibleGoal: false } } ]
````

</details>

## goals.pending-save

A successful save closes only the editor that submitted an unchanged draft; later edits, reopened editors and failed saves keep their draft.

**Example** — An earlier [goal save](https://github.com/murashit/codex-panel/commit/dafdad6132b82b3c10d77927bba4f18343f72530) must preserve later edits. The test treats reopening the editor as a new edit even when the text matches.

**Scope** — 5 enumerated histories. One save interrupted by an edit or a same-text reopen.

**Faults used for calibration**

- save closes a newer editor

[Law and model](../tests/features/chat/application/threads/goal-commands.model.ts) · [Oracle test](../tests/features/chat/application/threads/goal-commands.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 3**

History

````text
'reopened'
````

Model prediction

````text
{ editor: { objectiveDraft: 'Draft A' },
  saved: true,
  writes: [ [ 'thread', { objective: 'Draft A' } ] ] }
````

</details>

## history.refresh

A stale history page cannot publish its cursor, report an obsolete failure, or displace a live completion. Restoring overlapping history keeps a session notice in its original place between or after the surrounding answers. Answers recorded before an in-flight live completion precede it, and a subsequent successful refresh removes text no longer recorded in a retained turn. After a refresh fails, the reader can retry the older page without losing their place.

**Example** — [Which state wins](design.md#which-state-wins). A late page cannot erase a live completion. A later authoritative refresh may remove text absent from the recorded turn.

**Scope** — 11 enumerated histories. All orders of two successful replies and a live completion, plus both orders of an older page failure and a refresh failure before retry; an overlapping restore with a notice before or after the latest live answer; one partial restore followed by an authoritative refresh.

**Faults used for calibration**

- restoring both turns pushes an intervening notice below the later answer
- obsolete page temporarily removes the live answer
- stale refresh publishes an old cursor

[Law and model](../tests/features/chat/application/threads/history-controller.model.ts) · [Oracle test](../tests/features/chat/application/threads/history-controller.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ order: [ 'first', 'latest', 'live' ] }
````

Model prediction

````text
[ { checkpoint: 'first', value: { cursor: null, latestPageShown: false, loading: true, rows: [] } },
  { checkpoint: 'latest',
    value: { cursor: 'latest', latestPageShown: true, loading: false, rows: [ [ 'page', 'latest' ] ] } },
  { checkpoint: 'live',
    value:
     { cursor: 'latest',
       latestPageShown: true,
       loading: false,
       rows: [ [ 'page', 'latest' ], [ 'answer', 'Hello' ] ] } } ]
````

```mermaid
flowchart TD
    s0["first"] --> s1["latest"] --> s2["live"]
```

**Case 5**

History

````text
{ order: [ 'live', 'first', 'latest' ] }
````

Model prediction

````text
[ { checkpoint: 'live',
    value: { cursor: null, latestPageShown: false, loading: true, rows: [ [ 'answer', 'Hello' ] ] } },
  { checkpoint: 'first',
    value: { cursor: null, latestPageShown: false, loading: true, rows: [ [ 'answer', 'Hello' ] ] } },
  { checkpoint: 'latest',
    value:
     { cursor: 'latest',
       latestPageShown: true,
       loading: false,
       rows: [ [ 'page', 'latest' ], [ 'answer', 'Hello' ] ] } } ]
````

```mermaid
flowchart TD
    s0["live"] --> s1["first"] --> s2["latest"]
```

**Case 9**

History

````text
{ notice: 'before reply' }
````

Model prediction

````text
[ { checkpoint: 'restored reading order',
    value: [ 'Earlier', 'Previous answer', 'Session notice', 'Hello' ] } ]
````

</details>

## history.unsent-fork

Before sending anything in a fork, the reader can page back through the source conversation from the chosen turn. Later source turns stay out, and reading does not create the fork.

**Example** — [Work with Codex in Obsidian](../README.md#work-with-codex-in-obsidian). Scroll back before sending in a fork. The selected turn bounds the readable history and reading alone cannot commit the fork.

**Scope** — 3 enumerated histories. A connected panel forks from a completed turn before the newest source turn; zero, one, or two earlier pages.

**Faults used for calibration**

- the fork hides remaining source pages
- reading a second page takes material after the fork point

[Law and model](../tests/features/chat/host/fork-history.model.ts) · [Oracle test](../tests/features/chat/host/fork-history.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 2**

History

````text
1
````

Model prediction

````text
[ { checkpoint: 'fork draft',
    value: { forkCreations: 0, more: true, reads: [], visible: [ 'Chosen response' ] } },
  { checkpoint: 'older page',
    value:
     { forkCreations: 0,
       more: false,
       reads: [ [ 'source', 'before-choice' ] ],
       visible: [ 'Earlier note', 'Chosen response' ] } } ]
````

```mermaid
flowchart TD
    s0["fork draft"] --> s1["older page"]
```

**Case 3**

History

````text
2
````

Model prediction

````text
[ { checkpoint: 'fork draft',
    value: { forkCreations: 0, more: true, reads: [], visible: [ 'Chosen response' ] } },
  { checkpoint: 'older page',
    value:
     { forkCreations: 0,
       more: true,
       reads: [ [ 'source', 'before-choice' ] ],
       visible: [ 'Earlier note', 'Chosen response' ] } },
  { checkpoint: 'older page',
    value:
     { forkCreations: 0,
       more: false,
       reads: [ [ 'source', 'before-choice' ], [ 'source', 'before-earlier' ] ],
       visible: [ 'Opening note', 'Earlier note', 'Chosen response' ] } } ]
````

```mermaid
flowchart TD
    s0["fork draft"] --> s1["older page"] --> s2["older page"]
```

</details>

## inbound.child-answer

Respond once to the original child request and attach the visible result to its original parent turn, including when newer work starts. A request resolved by the server disappears without a local answer; a different request pending in the same panel remains answerable on its original channel. A failed delivery is reported rather than shown as answered; a retry, or a replay after closure, can still settle the child request once.

**Example** — A [server resolution](../src/generated/app-server/v2/ServerRequestResolvedNotification.ts) names one request. Resolving a child request removes its control and leaves a different pending request actionable.

**Scope** — 7 enumerated histories. An old answer during the next running turn or a subsequent optimistic start, and concurrent parent and child approvals that resolve in either order, fail delivery, or replay after closure.

**Faults used for calibration**

- a failed response is shown as answered
- resolving the child also retires the parent approval
- a second answer is visible under the newer turn
- answer moves into newer turn

[Law and model](../tests/features/chat/app-server/inbound/handler.model.ts) · [Oracle test](../tests/features/chat/app-server/inbound/handler.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'running'
````

Model prediction

````text
[ { checkpoint: 'visible result turns', value: [ 'turn-active' ] },
  { checkpoint: 'waiting', value: [ 'turn-active-prompt', 'turn-active-answer', 'approvalResult' ] },
  { checkpoint: 'settled',
    value:
     [ [ [ 81, { decision: 'accept' } ] ],
       0,
       [ [ 'turn-active', 'allowed', 'command' ] ],
       'next-turn',
       'next-turn-prompt',
       1,
       0 ] } ]
````

```mermaid
flowchart TD
    s0["visible result turns"] --> s1["waiting"] --> s2["settled"]
```

**Case 4**

History

````text
'resolve child while parent waits'
````

Model prediction

````text
[ { checkpoint: 'other request still actionable', value: { replies: [], waiting: [ 82 ] } },
  { checkpoint: 'answer the remaining request',
    value: { replies: [ [ 82, { decision: 'accept' } ] ], waiting: [] } } ]
````

```mermaid
flowchart TD
    s0["other request still actionable"] --> s1["answer the remaining request"]
```

**Case 6**

History

````text
'approval delivery fails'
````

Model prediction

````text
[ { checkpoint: 'answer not delivered',
    value: { delivered: [], failureReported: true, markedAnswered: false, rejected: 0 } },
  { checkpoint: 'child answer after retry',
    value: { delivered: [ [ 81, { decision: 'accept' } ] ], pending: 0, visibleTurns: [ 'turn-active' ] } } ]
````

```mermaid
flowchart TD
    s0["answer not delivered"] --> s1["child answer after retry"]
```

</details>

## inbound.concurrent-answers

Answering, skipping or cancelling a displayed request settles only that request once. Another open request retains its own answer and remains actionable.

**Example** — Answer one of two [open requests](../README.md#work-with-codex-in-obsidian) with the same field name. Its neighbor must retain its own draft and responder.

**Scope** — 20 enumerated histories. Two requests of the same kind in one conversation. Both forms use the same field name. Each offered decision is exercised.

**Faults used for calibration**

- a first decision also settles the second request

[Law and model](../tests/features/chat/host/thread-stream/concurrent-requests.model.ts) · [Oracle test](../tests/features/chat/host/thread-stream/concurrent-requests.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ choice: 'Submit', kind: 'question', laterFirst: false }
````

Model prediction

````text
[ { checkpoint: 'first decision',
    value:
     { first: [ { answers: { note: { answers: [ 'first answer' ] } } } ],
       remaining: [ 'Request B' ],
       second: [] } },
  { checkpoint: 'second decision',
    value:
     { first: [ { answers: { note: { answers: [ 'first answer' ] } } } ],
       remaining: [],
       second: [ { answers: { note: { answers: [ 'second answer' ] } } } ] } } ]
````

```mermaid
flowchart TD
    s0["first decision"] --> s1["second decision"]
```

</details>

## inventory.partial-refresh

A partial refresh shows the new inventory from the successful source and the previous inventory and error from the failed source. A successful retry updates both lists and clears the error.

**Example** — [Independent refreshes](https://github.com/murashit/codex-panel/commit/51994c67778c916f1ee29772506008b5d3684115) let plugins update even if the last MCP page fails. The test keeps the previous complete inventory so a missing page cannot hide tools.

**Scope** — 2 enumerated histories. One open conversation, installed plugins and two pages of MCP registrations. On refresh the plugins or the final MCP page can fail.

**Faults used for calibration**

- the first page replaces the previous complete MCP inventory after the second page fails
- the error disappears while old plugins are still shown

[Law and model](../tests/app-server/query/inventory-refresh.model.ts) · [Oracle test](../tests/app-server/query/inventory-refresh.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'plugins'
````

Model prediction

````text
[ { checkpoint: 'opened',
    value: { errors: [], mcp: [ 'server-1-east', 'server-1-west' ], plugin: 'plugin-1' } },
  { checkpoint: 'partially refreshed',
    value: { errors: [ 'plugins' ], mcp: [ 'server-2-east', 'server-2-west' ], plugin: 'plugin-1' } },
  { checkpoint: 'retried',
    value: { errors: [], mcp: [ 'server-3-east', 'server-3-west' ], plugin: 'plugin-3' } } ]
````

```mermaid
flowchart TD
    s0["opened"] --> s1["partially refreshed"] --> s2["retried"]
```

**Case 2**

History

````text
'mcp'
````

Model prediction

````text
[ { checkpoint: 'opened',
    value: { errors: [], mcp: [ 'server-1-east', 'server-1-west' ], plugin: 'plugin-1' } },
  { checkpoint: 'partially refreshed',
    value: { errors: [ 'mcp' ], mcp: [ 'server-1-east', 'server-1-west' ], plugin: 'plugin-2' } },
  { checkpoint: 'retried',
    value: { errors: [], mcp: [ 'server-3-east', 'server-3-west' ], plugin: 'plugin-3' } } ]
````

```mermaid
flowchart TD
    s0["opened"] --> s1["partially refreshed"] --> s2["retried"]
```

</details>

## inventory.thread-scope

Each thread receives its own MCP registrations, including when another panel's overlapping read completes first. Opening the inventory again after login shows the newly authorized list, even if the server goes offline immediately after its reply. Opening the status view shows the selected thread’s providers and installed plugins, including when returning to a previously viewed thread. Thread-scoped startup failures distinguish same-named registrations in different environments, belong to the affected conversation and remain visible when an older inventory read finishes.

**Example** — The [MCP status request](../src/generated/app-server/v2/ListMcpServerStatusParams.ts) can select a thread and environment. When two threads have identically named servers, a startup failure belongs only to the registration that failed.

**Scope** — 8 enumerated histories. Two threads with different servers, both completion orders, switching and reopening the status view, and an OAuth login or startup failures before or during a refresh for two environments in one thread.

**Faults used for calibration**

- second caller receives the first panel's registrations

[Law and model](../tests/app-server/query/tool-inventory-queries.model.ts) · [Oracle test](../tests/app-server/query/tool-inventory-queries.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'writing'
````

Model prediction

````text
[ { checkpoint: 'first result', value: [ 'writing' ] },
  { checkpoint: 'second result', value: [ 'research' ] },
  { checkpoint: 'both panels',
    value:
     [ { inventory: [ 'writing' ], registrations: [ 'writing' ] },
       { inventory: [ 'research' ], registrations: [ 'research' ] } ] } ]
````

```mermaid
flowchart TD
    s0["first result"] --> s1["second result"] --> s2["both panels"]
```

</details>

## metadata.partial-refresh

Permission choices and the usage meter update independently. A failed refresh retains that resource’s last displayed values until recovery, including every previously reported usage window. A successful read replaces the set: windows no longer reported do not linger.

**Example** — While checking [usage](../README.md#work-with-codex-in-obsidian), a failed read leaves the last usage windows visible. A successful read that omits a window removes it.

**Scope** — 2 enumerated histories. Two successful reads separated by one partial failure. Disallowed profiles never appear among the choices.

**Faults used for calibration**

- a failed limits refresh silently drops the weekly window
- a failed permission refresh clears the previous choices

[Law and model](../tests/app-server/query/metadata-refresh.model.ts) · [Oracle test](../tests/app-server/query/metadata-refresh.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'permissions'
````

Model prediction

````text
[ { checkpoint: 'initial display',
    value: { choices: [ ':first' ], usage: { '1w': '29%', '5h': '17%', monthly: '$9 / $100' } } },
  { checkpoint: 'partial refresh',
    value: { choices: [ ':first' ], usage: { '1w': '51%', '5h': '43%', monthly: '$37 / $100' } } },
  { checkpoint: 'recovered',
    value: { choices: [ ':third' ], usage: { '5h': '62%', monthly: '$54 / $100' } } } ]
````

```mermaid
flowchart TD
    s0["initial display"] --> s1["partial refresh"] --> s2["recovered"]
```

**Case 2**

History

````text
'limits'
````

Model prediction

````text
[ { checkpoint: 'initial display',
    value: { choices: [ ':first' ], usage: { '1w': '29%', '5h': '17%', monthly: '$9 / $100' } } },
  { checkpoint: 'partial refresh',
    value: { choices: [ ':second' ], usage: { '1w': '29%', '5h': '17%', monthly: '$9 / $100' } } },
  { checkpoint: 'recovered',
    value: { choices: [ ':third' ], usage: { '5h': '62%', monthly: '$54 / $100' } } } ]
````

```mermaid
flowchart TD
    s0["initial display"] --> s1["partial refresh"] --> s2["recovered"]
```

</details>

## metadata.provider-model-cache

Concurrent model reads return, publish and cache the catalog for each requested provider regardless of completion order. Replacing the connection stops the old catalog from publishing into the new environment.

**Example** — A [model list request](../src/generated/app-server/v2/ModelListParams.ts) can select a provider. A late reply for provider A cannot supply the choices for provider B.

**Scope** — 4 enumerated histories. Two providers within one connection, or the same provider across two connections switched during subscription or before its reply.

**Faults used for calibration**

- last reply overwrites both providers

[Law and model](../tests/app-server/query/provider-cache.model.ts) · [Oracle test](../tests/app-server/query/provider-cache.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'alpha'
````

Model prediction

````text
[ { checkpoint: 'first reply',
    value: { cached: [ [ 'alpha-model' ], null ], published: [ [ 'alpha-model' ], null ] } },
  { checkpoint: 'both replies',
    value:
     { cached: [ [ 'alpha-model' ], [ 'beta-model' ] ], published: [ [ 'alpha-model' ], [ 'beta-model' ] ] } },
  { checkpoint: 'caller results', value: [ [ 'alpha-model' ], [ 'beta-model' ] ] },
  { checkpoint: 'panels reopened', value: [ [ 'alpha-model' ], [ 'beta-model' ] ] } ]
````

```mermaid
flowchart TD
    s0["first reply"] --> s1["both replies"] --> s2["caller results"] --> s3["panels reopened"]
```

</details>

## receipts.conflict-retry

A rejected read acknowledgement refreshes the unread revision without marking it read. A fresh activation may acknowledge that revision, whether it changed or not.

**Example** — The [expectedRevision contract](../src/generated/app-server/v2/ThreadReadStateUpdateParams.ts) requires fresh user action after a conflict. A refresh supplies the next revision. A new visit authorizes the next acknowledgement.

**Scope** — 4 enumerated histories. One open thread, one conflict and a refresh returning the same or a newer unread revision.

**Faults used for calibration**

- automatically acknowledges the refreshed revision
- retries using the original stale revision

[Law and model](../tests/features/chat/host/session/receipt-conflict.model.ts) · [Oracle test](../tests/features/chat/host/session/receipt-conflict.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 3**

History

````text
{ reactivate: false, refreshed: 'updated' }
````

Model prediction

````text
[ { checkpoint: 'after conflict',
    value: { marked: [ 'seen' ], receipt: { revision: 'updated', unread: true } } },
  { checkpoint: 'settled', value: { marked: [ 'seen' ], receipt: { revision: 'updated', unread: true } } } ]
````

```mermaid
flowchart TD
    s0["after conflict"] --> s1["settled"]
```

**Case 4**

History

````text
{ reactivate: true, refreshed: 'updated' }
````

Model prediction

````text
[ { checkpoint: 'after conflict',
    value: { marked: [ 'seen' ], receipt: { revision: 'updated', unread: true } } },
  { checkpoint: 'settled',
    value: { marked: [ 'seen', 'updated' ], receipt: { revision: 'updated', unread: false } } } ]
````

```mermaid
flowchart TD
    s0["after conflict"] --> s1["settled"]
```

</details>

## receipts.revision-ownership

Background activity stays unread on the server until the panel is foregrounded. Only acknowledgement of the newest revision marks it read.

**Example** — The [read revision](../src/generated/app-server/v2/ThreadReadState.ts) protects unseen activity. If a message arrives before the previous acknowledgement, the newer revision stays unread.

**Scope** — 2 enumerated histories. A background notification, panel activation and two stale completions, including an unread later notification.

**Faults used for calibration**

- background panel marks unread activity as read on the server
- stale acknowledgement replaces the newer receipt
- latest unread receipt stays unread after acknowledgement

[Law and model](../tests/features/chat/host/session/thread-read-state.model.ts) · [Oracle test](../tests/features/chat/host/session/thread-read-state.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
false
````

Model prediction

````text
[ { checkpoint: 'read', value: { revision: 'newer', unread: true } },
  { checkpoint: 'background acknowledgements', value: [] },
  { checkpoint: 'foreground acknowledgements', value: [ 'newer' ] },
  { checkpoint: 'ack', value: { revision: 'newest', unread: false } },
  { checkpoint: 'latest receipt', value: [ { revision: 'newest', unread: false }, [ 'newer' ] ] } ]
````

```mermaid
flowchart TD
    s0["read"] --> s1["background acknowledgements"] --> s2["foreground acknowledgements"] --> s3["ack"] --> s4["latest receipt"]
```

**Case 2**

History

````text
true
````

Model prediction

````text
[ { checkpoint: 'read', value: { revision: 'newer', unread: true } },
  { checkpoint: 'background acknowledgements', value: [] },
  { checkpoint: 'foreground acknowledgements', value: [ 'newer' ] },
  { checkpoint: 'ack', value: { revision: 'newest', unread: true } },
  { checkpoint: 'latest receipt',
    value: [ { revision: 'newest', unread: false }, [ 'newer', 'newest' ] ] } ]
````

```mermaid
flowchart TD
    s0["read"] --> s1["background acknowledgements"] --> s2["foreground acknowledgements"] --> s3["ack"] --> s4["latest receipt"]
```

</details>

## requests.optional-deadline

An optional question warns the reader before it times out two minutes after receipt or the last edit. A replay changes the responder, not the deadline. On timeout only the latest responder receives an empty answer, and the expired draft is discarded.

**Example** — Codex marks a [question](../src/generated/app-server/v2/ToolRequestUserInputParams.ts) as blocking or optional. The two-minute interval is a Panel expectation. Editing restarts the clock, while replay to a different responder leaves it running.

**Scope** — Generated histories, 50 draws per campaign plus fixed and constructed cases. One request, up to twelve edits and replays.

**Faults used for calibration**

- untouched question has no countdown
- expired replay also answers the retired responder
- replay extends deadline

[Law and model](../tests/features/chat/host/thread-stream/optional-deadline.model.ts) · [Oracle test](../tests/features/chat/host/thread-stream/optional-deadline.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**untouched question**

History

````text
[]
````

Model prediction

````text
[ { checkpoint: 'expiry warning', value: true },
  { checkpoint: 'before timeout', value: [ [] ] },
  { checkpoint: 'expired', value: [ [ [ [ { answers: {} } ] ] ], 0 ] },
  { checkpoint: 'late draft', value: null } ]
````

```mermaid
flowchart TD
    s0["expiry warning"] --> s1["before timeout"] --> s2["expired"] --> s3["late draft"]
```

**replay after edit**

History

````text
[ [ 'edit', 500 ], [ 'replay', 100 ] ]
````

Model prediction

````text
[ { checkpoint: 'expiry warning', value: true },
  { checkpoint: 'before timeout', value: [ [], [] ] },
  { checkpoint: 'expired', value: [ [ [], [ [ { answers: {} } ] ] ], 0 ] },
  { checkpoint: 'late draft', value: null } ]
````

```mermaid
flowchart TD
    s0["expiry warning"] --> s1["before timeout"] --> s2["expired"] --> s3["late draft"]
```

</details>

## rewrite.editor-target

Rewrite is available for a nonblank selection in an open Markdown note. Changing or replacing the selected file or editing the target retires the proposal permanently. Surrounding edits preserve the chosen occurrence. Reopening Rewrite targets the new selection even if the previous request finishes later.

**Example** — While previewing a [rewrite](../README.md#connect-your-notes-and-codex), editing the preceding paragraph moves the target but leaves the proposal applicable. Editing the selected words invalidates the proposal even after undo.

**Scope** — 16 enumerated histories. Changes inside or at either edge of the selection, restored text, replaced or renamed files, and closing a proposal on environment replacement or plugin unload.

**Faults used for calibration**

- stale proposal edits a restored selection

[Law and model](../tests/features/selection-rewrite/selection-rewrite-command.model.ts) · [Oracle test](../tests/features/selection-rewrite/selection-rewrite-command.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 2**

History

````text
'restored'
````

Model prediction

````text
[ { checkpoint: 'invoke Rewrite', value: true },
  { checkpoint: 'invalid', value: [ 'Revise this sentence.', true, 1, true, true ] },
  { checkpoint: 'new selection', value: [ 2, true ] },
  { checkpoint: 'apply', value: [ 'Recovered rewrite.', false ] } ]
````

```mermaid
flowchart TD
    s0["invoke Rewrite"] --> s1["invalid"] --> s2["new selection"] --> s3["apply"]
```

</details>

## rewrite.generation

Rewrite sends the whole selected passage, with nearby context and a visible indication when context is omitted. It asks Codex to preserve Obsidian markup unless the user requests a change. An unsupported server request gets a protocol error without interrupting the rewrite. Only the current generation supplies preview and final text; failures leave no applicable proposal, explain their cause, and allow retry.

**Example** — [Connect your notes and Codex](../README.md#connect-your-notes-and-codex). A failed suggestion must leave nothing applicable. Only the retried request can provide the next preview.

**Scope** — 16 enumerated histories. Checks the instructions sent, not whether a model follows them. Two settled attempts and a third cancelled by closing Rewrite, including duplicate submits and late progress. Covers short and oversized selections in long notes without requiring a particular excerpt length or exact diagnostic wording.

**Faults used for calibration**

- retired generation overwrites preview

[Law and model](../tests/features/selection-rewrite/rewrite-session.model.ts) · [Oracle test](../tests/features/selection-rewrite/rewrite-session.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ passage: 'short note', results: [ 'success', 'success' ] }
````

Model prediction

````text
[ { checkpoint: 'open Rewrite', value: true },
  { checkpoint: 'warning', value: 'Please select the text again' },
  { checkpoint: 'active attempts', value: 1 },
  { checkpoint: 'previous failure cleared', value: true },
  { checkpoint: 'submitted request',
    value:
     { completeSelection: true,
       destination: 'thread',
       effort: 'high',
       instructionIncluded: true,
       model: 'chosen-model',
       preserveMarkupUnlessAsked: true,
       relevantContext: true,
       requestsReplacement: true } },
  { checkpoint: 'unexpected request rejected', value: true },
  { checkpoint: 'generating', value: true },
  { checkpoint: 'reasoning', value: true },
  { checkpoint: 'writing', value: true },
  { checkpoint: 'progress', value: [ '0', null ] },
  { checkpoint: 'settlement', value: [ '', 'replacement 0' ] },
  { checkpoint: 'progress status cleared', value: true },
  { checkpoint: 'active attempts', value: 2 },
  { checkpoint: 'previous failure cleared', value: true },
  { checkpoint: 'submitted request',
    value:
     { completeSelection: true,
       destination: 'thread',
       effort: 'high',
       instructionIncluded: true,
       model: 'chosen-model',
       preserveMarkupUnlessAsked: true,
       relevantContext: true,
       requestsReplacement: true } },
  { checkpoint: 'generating', value: true },
  { checkpoint: 'reasoning', value: true },
  { checkpoint: 'writing', value: true },
  { checkpoint: 'progress', value: [ '1', null ] },
  { checkpoint: 'settlement', value: [ '', 'replacement 1' ] },
  { checkpoint: 'progress status cleared', value: true },
  { checkpoint: 'closing cancels generation', value: true } ]
````

```mermaid
flowchart TD
    s0["open Rewrite"] --> s1["warning"] --> s2["active attempts"] --> s3["previous failure cleared"] --> s4["submitted request"] --> s5["unexpected request rejected"] --> s6["generating"] --> s7["reasoning"] --> s8["writing"] --> s9["progress"] --> s10["settlement"] --> s11["progress status cleared"] --> s12["active attempts"] --> s13["previous failure cleared"] --> s14["submitted request"] --> s15["generating"] --> s16["reasoning"] --> s17["writing"] --> s18["progress"] --> s19["settlement"] --> s20["progress status cleared"] --> s21["closing cancels generation"]
```

</details>

## rpc.request-settlement

The first reply, deadline, or disconnect settles the caller. A server error preserves the method, code and details. On success the response is adopted before subsequent notifications. The first late reply to a recent timeout is ignored; another reply to a settled request on a live transport is diagnosed. After repeated deadlines the connection can still settle a new request.

**Example** — After a [request deadline](https://github.com/murashit/codex-panel/commit/71ccc64b00402f061ed5a77f714cd880cff903c7), the test expects the caller to ignore its late reply and a new request on the same transport to succeed.

**Scope** — 37 enumerated histories. One request with a 10 ms deadline, a repeated reply, and an unrelated request pending until disconnect. Events begin at 9 ms and cover all six orderings. A separate history expires a batch of outstanding requests before a new read.

**Faults used for calibration**

- a reply before its deadline is rejected as timed out
- a late reply overrides the timeout
- replayed response settles the unrelated caller before disconnect

[Law and model](../tests/app-server/connection/rpc-deadline.model.ts) · [Oracle test](../tests/app-server/connection/rpc-deadline.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ order: [ 'reply', 'deadline', 'disconnect' ], serverError: false }
````

Model prediction

````text
[ { checkpoint: 'before disconnect', value: true },
  { checkpoint: 'adopted responses at notification', value: [ [ 'ZmlsZQ==' ] ] },
  { checkpoint: 'settled',
    value: [ [ 'fulfilled', { dataBase64: 'ZmlsZQ==' } ], [ 'orphan', 'orphan' ], 'disconnected' ] } ]
````

```mermaid
flowchart TD
    s0["before disconnect"] --> s1["adopted responses at notification"] --> s2["settled"]
```

**Case 3**

History

````text
{ order: [ 'deadline', 'reply', 'disconnect' ], serverError: false }
````

Model prediction

````text
[ { checkpoint: 'before disconnect', value: true },
  { checkpoint: 'adopted responses at notification', value: [ [] ] },
  { checkpoint: 'settled', value: [ [ 'rejected', 'timeout' ], [ 'orphan' ], 'disconnected' ] } ]
````

```mermaid
flowchart TD
    s0["before disconnect"] --> s1["adopted responses at notification"] --> s2["settled"]
```

</details>

## rpc.structured-result

A private title or rewrite receives the last nonblank final answer, including an unclassified legacy answer. Commentary and partial answers never become the result, whether streamed or supplied in a completion snapshot.

**Example** — Codex distinguishes [partial and final answers](../src/generated/app-server/MessagePhase.ts). A partial answer after a final one must leave the final result intact. For historical context see Codex 0.174, thread_state.rs, track_current_turn_event.

**Scope** — Generated histories, 100 draws per campaign plus fixed and constructed cases. Up to twelve agent and plan items, with unrelated thread output and either acknowledgement order.

**Faults used for calibration**

- a partial JSON answer becomes the result
- blank or plan replaces the answer

[Law and model](../tests/app-server/services/structured-output.model.ts) · [Oracle test](../tests/app-server/services/structured-output.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**only nonfinal messages contain plausible output**

History

````text
{ completionFirst: false,
  entries:
   [ { kind: 'commentary', text: '{"title":"interim"}' },
     { kind: 'partial', text: '{"title":"partial"}' } ] }
````

Model prediction

````text
[ { checkpoint: 'streamed', value: null }, { checkpoint: 'snapshot', value: null } ]
````

```mermaid
flowchart TD
    s0["streamed"] --> s1["snapshot"]
```

**plan and blank after final answer**

History

````text
{ completionFirst: true,
  entries:
   [ { kind: 'final', text: ' answer ' }, { kind: 'plan', text: 'plan' }, { kind: 'final', text: '  ' } ] }
````

Model prediction

````text
[ { checkpoint: 'streamed', value: 'answer' }, { checkpoint: 'snapshot', value: 'answer' } ]
````

```mermaid
flowchart TD
    s0["streamed"] --> s1["snapshot"]
```

</details>

## rpc.structured-turn-settlement

Result delivery requires both an accepted start and completion before abort. Settlement disconnects exactly once and suppresses late progress.

**Example** — In one test history the driver delivers [completion](../src/generated/app-server/v2/TurnCompletedNotification.ts) before the [start reply](../src/generated/app-server/v2/TurnStartResponse.ts). Aborting in between must prevent delivery of the cancelled result.

**Scope** — 6 enumerated histories. All six delivery orders for one turn.

**Faults used for calibration**

- double disconnect

[Law and model](../tests/app-server/services/ephemeral-structured-turn.model.ts) · [Oracle test](../tests/app-server/services/ephemeral-structured-turn.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ order: [ 'reply', 'completion', 'abort' ] }
````

Model prediction

````text
[ { checkpoint: 'start requested', value: true },
  { checkpoint: 'reply',
    value:
     { disconnects: 0,
       outcome: [ 'pending' ],
       progress: [ 'reasoning-activity', 'starting preview', 'working preview' ] } },
  { checkpoint: 'completion',
    value:
     { disconnects: 1,
       outcome: [ 'fulfilled', '{"ok":true}' ],
       progress: [ 'reasoning-activity', 'starting preview', 'working preview' ] } },
  { checkpoint: 'abort',
    value:
     { disconnects: 1,
       outcome: [ 'fulfilled', '{"ok":true}' ],
       progress: [ 'reasoning-activity', 'starting preview', 'working preview' ] } } ]
````

```mermaid
flowchart TD
    s0["start requested"] --> s1["reply"] --> s2["completion"] --> s3["abort"]
```

</details>

## runtime.intent-ownership

After leaving and revisiting the same thread, a late response cannot settle or report an error on the new selection. Selecting even the same model again can complete with the new response.

**Example** — Reopen a conversation and choose the same model again. A late response to the first choice cannot confirm the second. The test distinguishes local requests. Server [settings notifications](../src/generated/app-server/v2/ThreadSettingsUpdatedNotification.ts) carry no visit ID.

**Scope** — 3 enumerated histories. Two visits with outstanding requests for the same model. The old request may succeed, be rejected, or lose its reply.

**Faults used for calibration**

- the old acknowledgement settles the new selection

[Law and model](../tests/features/chat/application/runtime/settings-commands.model.ts) · [Oracle test](../tests/features/chat/application/runtime/settings-commands.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'accepted'
````

Model prediction

````text
[ { checkpoint: 'old reply and current notification',
    value: { newSettled: false, notices: [], oldAccepted: false } },
  { checkpoint: 'current reply',
    value: { newAccepted: true, notices: [], writes: [ [ 'thread', 'gpt-5.5' ], [ 'thread', 'gpt-5.5' ] ] } } ]
````

```mermaid
flowchart TD
    s0["old reply and current notification"] --> s1["current reply"]
```

</details>

## runtime.pending-user-actions

An open decision belongs to the environment and panel that presented it. Replacing the execution environment retires old navigation and confirmations and permits new actions there. Closing just the panel retires its dialog and preserves the settings page's confirmation. In the same environment, keeping or dismissing an edited fork leaves its text editable; only an explicit discard returns to its source.

**Example** — [Which state wins](design.md#which-state-wins). Closing a panel retires its dialog but leaves the settings confirmation available. Replacing the environment retires both.

**Scope** — 5 enumerated histories. A chat panel and the archive settings start open. A settings change can preserve or replace the environment, or the panel can close independently. Both environments contain an archived thread with the same ID.

**Faults used for calibration**

- dismissing the confirmation silently loses the draft
- a retired dialog remains actionable

[Law and model](../tests/execution-environment.model.ts) · [Oracle test](../tests/execution-environment.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'switch environment'
````

Model prediction

````text
[ { checkpoint: 'fork and archive both await confirmation',
    value: { archiveConfirming: true, forkDialogOpen: true } },
  { checkpoint: 'pending actions after the transition',
    value: { archiveConfirming: false, forkDialogOpen: false, returnedToSource: false } },
  { checkpoint: 'act on original fork confirmation', value: false },
  { checkpoint: 'confirm a new draft in the replacement', value: 'replacement-source' },
  { checkpoint: 'navigation from both environments',
    value: { currentPanelThread: 'fresh', retiredNavigationSent: false } } ]
````

```mermaid
flowchart TD
    s0["fork and archive both await confirmation"] --> s1["pending actions after the transition"] --> s2["act on original fork confirmation"] --> s3["confirm a new draft in the replacement"] --> s4["navigation from both environments"]
```

**Case 5**

History

````text
'dismiss the dialog'
````

Model prediction

````text
[ { checkpoint: 'fork and archive both await confirmation',
    value: { archiveConfirming: true, forkDialogOpen: true } },
  { checkpoint: 'pending actions after the transition',
    value: { archiveConfirming: true, forkDialogOpen: true, returnedToSource: false } },
  { checkpoint: 'decline discard',
    value: { dialogOpen: false, draft: 'unsent note', editable: true, returns: [] } },
  { checkpoint: 'edit and explicitly discard later',
    value: { offeredAgain: true, returns: [ 'source' ] } } ]
````

```mermaid
flowchart TD
    s0["fork and archive both await confirmation"] --> s1["pending actions after the transition"] --> s2["decline discard"] --> s3["edit and explicitly discard later"]
```

</details>

## runtime.reviewer-policy

The shield shows the thread’s reviewer when Codex reports one, otherwise the vault default. The shield and /auto-review both request the opposite reviewer only if requirements permit it; otherwise the current selection stays in place.

**Example** — Both controls must respect [allowedApprovalsReviewers](../src/generated/app-server/v2/ConfigRequirements.ts). A resumed thread uses [approvalsReviewer](../src/generated/app-server/v2/ThreadResumeResponse.ts) when present.

**Scope** — 18 enumerated histories. A new panel uses the vault default. A resumed conversation uses the reviewer in the server response. Managed requirements can fix either selection.

**Faults used for calibration**

- blocked reviewer sent to Codex

[Law and model](../tests/app-server/query/reviewer-policy.model.ts) · [Oracle test](../tests/app-server/query/reviewer-policy.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 2**

History

````text
{ allowed: [ 'user' ], configured: 'user', control: 'shield', override: null }
````

Model prediction

````text
[ { checkpoint: 'initial reviewer', value: false },
  { checkpoint: 'reviewer selection', value: { active: false, updates: [] } } ]
````

```mermaid
flowchart TD
    s0["initial reviewer"] --> s1["reviewer selection"]
```

</details>

## runtime.settings-confirmation

An acknowledged change consumes its intent only if the connection has remained live and the latest settings still match when the caller resumes. An unconfirmed change is retried before sending. A rejected change reports the reason and is discarded. A model change that also normalizes effort is not confirmed by a snapshot matching just one field.

**Example** — The [thread settings](../src/generated/app-server/v2/ThreadSettings.ts) report both model and effort. If the model change also adjusts effort, matching the model alone leaves the change unconfirmed.

**Scope** — 10 enumerated histories. One thread, a model change with or without effort normalization, and a notification burst with optional connection loss and restoration before or after acknowledgement.

**Faults used for calibration**

- only the model matches, but the entire change was accepted
- transient match clears intent after ACK

[Law and model](../tests/features/chat/application/runtime/settings-confirmation.model.ts) · [Oracle test](../tests/features/chat/application/runtime/settings-confirmation.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ ackFirst: true, afterMatch: 'superseded' }
````

Model prediction

````text
{ accepted: false, active: 'other', pending: { kind: 'set', value: 'requested' } }
````

**Case 9**

History

````text
{ firstField: 'model' }
````

Model prediction

````text
{ accepted: true,
  active: [ 'narrow', 'medium' ],
  prematurelyAccepted: false,
  submitted: [ { effort: 'medium', model: 'narrow' } ] }
````

</details>

## selection.editor-ownership

Only the foreground panel paints its retained editor selection. Hiding, releasing, or closing one panel’s selection never clears the foreground selection of another.

**Example** — Close a background panel. Because panels are [independent working surfaces](design.md#which-state-wins), clearing its highlight must leave the foreground selection intact.

**Scope** — 4 enumerated histories. Two retained selections in one editor, foreground switches, enabling and releasing a retention, and closing either panel first.

**Faults used for calibration**

- first owner disposal removes both highlights
- closing the background panel removes the foreground decoration

[Law and model](../tests/features/chat/host/obsidian/vault-composer-context-reference-provider.model.ts) · [Oracle test](../tests/features/chat/host/obsidian/vault-composer-context-reference-provider.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'refocus survivor'
````

Model prediction

````text
[ { checkpoint: 'captured', value: [ true, true ] },
  { checkpoint: 'first', value: [ 'alpha' ] },
  { checkpoint: 'second', value: [ 'beta' ] },
  { checkpoint: 'first again', value: [ 'alpha' ] },
  { checkpoint: 'disposed', value: [] },
  { checkpoint: 'surviving', value: [ 'beta' ] },
  { checkpoint: 'closed', value: [] } ]
````

```mermaid
flowchart TD
    s0["captured"] --> s1["first"] --> s2["second"] --> s3["first again"] --> s4["disposed"] --> s5["surviving"] --> s6["closed"]
```

**Case 4**

History

````text
'close background'
````

Model prediction

````text
[ { checkpoint: 'captured', value: [ true, true ] },
  { checkpoint: 'first', value: [ 'alpha' ] },
  { checkpoint: 'second', value: [ 'beta' ] },
  { checkpoint: 'first again', value: [ 'alpha' ] },
  { checkpoint: 'background hidden', value: [ 'alpha' ] },
  { checkpoint: 'background enabled', value: [ 'alpha' ] },
  { checkpoint: 'background gone', value: [ 'alpha' ] },
  { checkpoint: 'foreground hidden', value: [] },
  { checkpoint: 'foreground enabled', value: [ 'alpha' ] },
  { checkpoint: 'closed', value: [] } ]
````

```mermaid
flowchart TD
    s0["captured"] --> s1["first"] --> s2["second"] --> s3["first again"] --> s4["background hidden"] --> s5["background enabled"] --> s6["background gone"] --> s7["foreground hidden"] --> s8["foreground enabled"] --> s9["closed"]
```

</details>

## selection.reading-capture

A Reading-view quote survives focusing Panel and redrawing the same note. Changing or switching the note, clearing the selection or selecting across the note boundary retires it. Only a fresh selection in the current note replaces it.

**Example** — Redrawing an unchanged note keeps the [selected quote](../README.md#connect-your-notes-and-codex). Switching notes requires a fresh selection so the old quote cannot be attributed to the new note.

**Scope** — 10 enumerated histories. Mouse and keyboard capture, deselection and cross-boundary selection in two notes; redraw, modification and file switch before a fresh quote.

**Faults used for calibration**

- redrawing the preview loses the chosen excerpt
- modifying a note keeps offering a stale excerpt

[Law and model](../tests/features/chat/host/obsidian/reading-capture.model.ts) · [Oracle test](../tests/features/chat/host/obsidian/reading-capture.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ capture: 'mouse', event: 'preview redraw' }
````

Model prediction

````text
[ { checkpoint: 'selected', value: { path: 'Alpha.md', text: 'First visible passage' } },
  { checkpoint: 'in Panel', value: { path: 'Alpha.md', text: 'First visible passage' } },
  { checkpoint: 'after change', value: { path: 'Alpha.md', text: 'First visible passage' } },
  { checkpoint: 'fresh selection', value: { path: 'Alpha.md', text: 'Second visible passage' } } ]
````

```mermaid
flowchart TD
    s0["selected"] --> s1["in Panel"] --> s2["after change"] --> s3["fresh selection"]
```

**Case 2**

History

````text
{ capture: 'mouse', event: 'note modified' }
````

Model prediction

````text
[ { checkpoint: 'selected', value: { path: 'Alpha.md', text: 'First visible passage' } },
  { checkpoint: 'in Panel', value: { path: 'Alpha.md', text: 'First visible passage' } },
  { checkpoint: 'after change', value: null },
  { checkpoint: 'fresh selection', value: { path: 'Alpha.md', text: 'Second visible passage' } } ]
````

```mermaid
flowchart TD
    s0["selected"] --> s1["in Panel"] --> s2["after change"] --> s3["fresh selection"]
```

</details>

## settings.archive-row-identity

Same-named archived conversations remain distinguishable by ID. Restoring or confirming deletion affects only the chosen conversation, regardless of row order.

**Example** — Show two [archived conversations](../README.md#manage-conversations) with the same name in either order. Only the chosen ID can be restored or deleted.

**Scope** — 4 enumerated histories. Two rows with identical names, timestamps and ID prefixes. No required abbreviation, date format or sort order.

**Faults used for calibration**

- the adjacent namesake receives the action

[Law and model](../tests/settings/archived-thread-identity.model.ts) · [Oracle test](../tests/settings/archived-thread-identity.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ action: 'restore', reverse: false }
````

Model prediction

````text
[ { checkpoint: 'identifiable row', value: true },
  { checkpoint: 'action', value: [ [ 'restore', 'chosen' ] ] } ]
````

```mermaid
flowchart TD
    s0["identifiable row"] --> s1["action"]
```

</details>

## settings.concurrent-edits

Concurrent external reload and local edits to distinct preferences preserve every confirmed field in memory and storage. A rejected save reports its failure and rolls back only its own field; the user can retry it.

**Example** — Reload one preference while a local edit to another is queued. Saving the queued edit must preserve the reloaded value. See [the external edit fix](https://github.com/murashit/codex-panel/commit/af7a667e5c9d4f8aa9b5112b355565155fd90845).

**Scope** — 14 enumerated histories. External reload and pairs of disjoint UI edits, including one rejected save before a queued edit.

**Faults used for calibration**

- stale storage overwrites UI edit

[Law and model](../tests/settings/external-reload.model.ts) · [Oracle test](../tests/settings/external-reload.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ before: 0, keys: [ 'showToolbar', 'newConversationsEphemeral' ] }
````

Model prediction

````text
[ { checkpoint: 'completed',
    value:
     [ { archiveExportEnabled: false,
         codexPath: 'external-codex',
         newConversationsEphemeral: true,
         referenceActiveNoteOnSend: false,
         scrollThreadFromComposerEdges: false,
         sendShortcut: 'enter',
         showToolbar: false },
       { archiveExportEnabled: false,
         codexPath: 'external-codex',
         newConversationsEphemeral: true,
         referenceActiveNoteOnSend: false,
         scrollThreadFromComposerEdges: false,
         sendShortcut: 'enter',
         showToolbar: false },
       { archiveExportEnabled: false,
         codexPath: 'external-codex',
         newConversationsEphemeral: true,
         referenceActiveNoteOnSend: false,
         scrollThreadFromComposerEdges: false,
         sendShortcut: 'enter',
         showToolbar: false } ] } ]
````

</details>

## settings.details-refresh

After a settings refresh, each section shows its last successful result and identifies its own failure, if any. Retrying updates failed sections and clears their errors.

**Example** — During [settings refresh](https://github.com/murashit/codex-panel/commit/d72ceacd9433eed0bdd325edf3c87c1619e229f2), a failed hooks read leaves new model choices usable. The test expects retrying hooks to clear that section’s error.

**Scope** — 4 enumerated histories. Previously loaded model choices, hooks and archived threads. A section's next read can fail while another succeeds; a subsequent retry succeeds.

**Faults used for calibration**

- stale hooks are hidden on read failure

[Law and model](../tests/settings/host/details-refresh.model.ts) · [Oracle test](../tests/settings/host/details-refresh.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
[ 'hooks' ]
````

Model prediction

````text
[ { checkpoint: 'opened',
    value:
     { archive: { error: false, first: true, next: false },
       hooks: { error: false, first: true, next: false },
       models: { error: false, first: true, next: false } } },
  { checkpoint: 'partial refresh',
    value:
     { archive: { error: false, first: false, next: true },
       hooks: { error: true, first: true, next: false },
       models: { error: false, first: false, next: true } } },
  { checkpoint: 'retry',
    value:
     { archive: { error: false, first: false, next: true },
       hooks: { error: false, first: false, next: true },
       models: { error: false, first: false, next: true } } } ]
````

```mermaid
flowchart TD
    s0["opened"] --> s1["partial refresh"] --> s2["retry"]
```

</details>

## settings.environment-actions

Deleting an archived conversation requires confirmation for that conversation in its current Codex environment. Changing an unrelated preference preserves the pending confirmation. Retired archive and hook controls cannot perform actions in the replacement environment.

**Example** — [Which state wins](design.md#which-state-wins). An archived thread with the same ID in another environment needs its own deletion confirmation.

**Scope** — 6 enumerated histories. Two environments expose different archived conversations with the same ID. The settings view stays open across a preference reload.

**Faults used for calibration**

- confirmation transfers to another conversation with the same ID

[Law and model](../tests/settings/host/environment-actions.model.ts) · [Oracle test](../tests/settings/host/environment-actions.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ editing: false, scenario: 'replace environment' }
````

Model prediction

````text
[ { checkpoint: 'first click', value: [ true, true, true, [], [] ] },
  { checkpoint: 'after reload', value: [ true, false ] },
  { checkpoint: 'retired row actions', value: [ [], [] ] },
  { checkpoint: 'next click', value: [ [], [] ] },
  { checkpoint: 'confirm new conversation', value: [ [], [ [ 'thread/delete', 'shared-id' ] ] ] } ]
````

```mermaid
flowchart TD
    s0["first click"] --> s1["after reload"] --> s2["retired row actions"] --> s3["next click"] --> s4["confirm new conversation"]
```

</details>

## settings.focused-input

Leaving a preference untouched preserves an external update. A focused preference field preserves its edited draft across external changes. Committing saves the chosen field, and reopening shows the saved value. A closed field ignores later edits.

**Example** — A [settings reload](https://github.com/murashit/codex-panel/commit/c72d5b309f8251bea8a3d2ee846f27aa18daee3f) updates an untouched field. If the user has already typed, preserve the draft.

**Scope** — 11 enumerated histories. Both blur and Enter commit; IME composition and stale events after unmount.

**Faults used for calibration**

- external update replaces focused draft

[Law and model](../tests/settings/controls.model.ts) · [Oracle test](../tests/settings/controls.oracle.obsidian.test.tsx)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'blur'
````

Model prediction

````text
[ { checkpoint: 'editing', value: [ ' draft ', [] ] },
  { checkpoint: 'commit', value: [ 'draft', [ 'draft' ] ] },
  { checkpoint: 'unfocused input', value: 'external after commit' },
  { checkpoint: 'retired', value: [ 'draft' ] } ]
````

```mermaid
flowchart TD
    s0["editing"] --> s1["commit"] --> s2["unfocused input"] --> s3["retired"]
```

</details>

## settings.hook-view

A pending hook write remains busy across reopening. A failed write reports to an open view of its own environment, never a hidden view or a replacement; it cannot settle a different environment’s pending write.

**Example** — Reopening a view in the [same runtime context](design.md#which-state-wins) shows a pending hook write. A new environment can have its own independent write.

**Scope** — 4 enumerated histories. Hidden or reopened view with or without resource replacement.

**Faults used for calibration**

- retired hook write notifies replacement

[Law and model](../tests/settings/host/tab-resources.model.ts) · [Oracle test](../tests/settings/host/tab-resources.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ reopened: true, replaced: true }
````

Model prediction

````text
[ { checkpoint: 'pending', value: 'idle' },
  { checkpoint: 'settled', value: [ [], 'loading' ] },
  { checkpoint: 'new write settled', value: 'idle' } ]
````

```mermaid
flowchart TD
    s0["pending"] --> s1["settled"] --> s2["new write settled"]
```

</details>

## settings.secret-edit

A corrupt mapping is recoverable. Renaming preserves the selected secret. Linking validates the selection at commit time and saves only its ID. The order of stored mappings is immaterial.

**Example** — Remove the selected [Obsidian secret](../README.md#work-with-codex-in-obsidian) before saving a link. Rejecting the stale selection prevents a mapping to an unintended secret.

**Scope** — 11 enumerated histories. Secret stays available or disappears during linking. Edit, cancel or unlink one of two mappings. A pending edit excludes conflicting row actions. A missing entry needs an explicit replacement. With an empty keychain the user can cancel, add a secret, and retry.

**Faults used for calibration**

- deleted keychain ID persisted

[Law and model](../tests/settings/host/tab.model.ts) · [Oracle test](../tests/settings/host/tab.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'removed'
````

Model prediction

````text
[ { checkpoint: 'reset', value: [] },
  { checkpoint: 'incomplete link', value: true },
  { checkpoint: 'complete link', value: true },
  { checkpoint: 'first save', value: [] },
  { checkpoint: 'failure shown', value: true },
  { checkpoint: 'saved', value: [ { name: 'TOKEN', secretId: 'second' } ] } ]
````

```mermaid
flowchart TD
    s0["reset"] --> s1["incomplete link"] --> s2["complete link"] --> s3["first save"] --> s4["failure shown"] --> s5["saved"]
```

</details>

## stream.chunk-boundaries

Assistant, plan and tool text preserve every chunk in arrival order, without changing their established identities. Concurrent commands show only their own output in work details, even when a first chunk arrives before its start notification. Finishing one command does not mark its still-running neighbor complete.

**Example** — Each [command output delta](../src/generated/app-server/v2/CommandExecutionOutputDeltaNotification.ts) identifies an item. Interleave two outputs and finish one command. The other must still show its own output and remain running.

**Scope** — Generated histories, 100 draws per campaign plus fixed and constructed cases. One to ten chunks from a limited alphabet including Japanese text, emoji and plan markup through app-server notifications, including interleaved output for two commands before their full command records.

**Faults used for calibration**

- final chunk lost
- other command marked completed too

[Law and model](../tests/features/chat/domain/thread-stream/streaming-items.model.ts) · [Oracle test](../tests/features/chat/domain/thread-stream/streaming-items.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**split plan tag**

History

````text
[ '<proposed_', 'plan>\nWork', '\n</proposed_plan>' ]
````

Model prediction

````text
[ { checkpoint: 'chunk',
    value:
     [ [ [ 'command', '<proposed_' ], [ 'other-command', '.' ] ],
       [ [ 'reply', 'assistantResponse', '<proposed_' ], [ 'plan', 'proposedPlan', '<proposed_' ] ],
       [ [ 'tool', '<proposed_' ] ] ] },
  { checkpoint: 'chunk',
    value:
     [ [ [ 'command', '<proposed_plan>\nWork' ], [ 'other-command', '..' ] ],
       [ [ 'reply', 'assistantResponse', '<proposed_plan>\nWork' ],
         [ 'plan', 'proposedPlan', '<proposed_plan>\nWork' ] ],
       [ [ 'tool', '<proposed_plan>\nWork' ] ] ] },
  { checkpoint: 'chunk',
    value:
     [ [ [ 'command', '<proposed_plan>\nWork\n</proposed_plan>' ], [ 'other-command', '...' ] ],
       [ [ 'reply', 'assistantResponse', '<proposed_plan>\nWork\n</proposed_plan>' ],
         [ 'plan', 'proposedPlan', '<proposed_plan>\nWork\n</proposed_plan>' ] ],
       [ [ 'tool', '<proposed_plan>\nWork\n</proposed_plan>' ] ] ] },
  { checkpoint: 'work before completion',
    value:
     [ [ 'command', 'running', '<proposed_plan>\nWork\n</proposed_plan>' ],
       [ 'other-command', 'running', '...' ] ] },
  { checkpoint: 'work after completion',
    value:
     [ [ 'command', 'completed', '<proposed_plan>\nWork\n</proposed_plan>' ],
       [ 'other-command', 'running', '...' ] ] } ]
````

```mermaid
flowchart TD
    s0["chunk"] --> s1["chunk"] --> s2["chunk"] --> s3["work before completion"] --> s4["work after completion"]
```

</details>

## stream.snapshot-identity

A recorded message replaces a Panel send and carries its notes only when their identities match, never just because their text or order matches. Replaying history or receiving a partial completion preserves already observed messages and their sources. When paging, a previously confirmed source follows its recorded message ID; an unconfirmed source follows its own submission receipt.

**Example** — Panel sends a [clientUserMessageId](../src/generated/app-server/v2/TurnStartParams.ts). A foreign message with matching text but no matching ID cannot claim the notes attached to the send.

**Scope** — Generated histories, 100 draws per campaign plus fixed and constructed cases. Up to twenty same-turn submissions, including web inputs, foreign untagged messages, repeated text, and empty or last-answer-only completion summaries. History may page out and later restore a confirmed note or web source, or first contain an unrelated prompt before the matching web follow-up arrives.

**Faults used for calibration**

- the restored message loses its page source when its client ID is absent
- two senders’ rows coalesced

[Law and model](../tests/features/chat/domain/thread-stream/turn-snapshot.model.ts) · [Oracle test](../tests/features/chat/domain/thread-stream/turn-snapshot.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**confirmed web source returns on an older page**

History

````text
{ confirmedSource: 'web page' }
````

Model prediction

````text
[ { checkpoint: 'confirmed source', value: [ [ 'saved', [ 'https://example.org/article' ] ] ] },
  { checkpoint: 'different prompt on the latest page', value: [ [ 'other', [] ] ] },
  { checkpoint: 'source on the older page',
    value: [ [ 'saved', [ 'https://example.org/article' ] ], [ 'other', [] ] ] } ]
````

```mermaid
flowchart TD
    s0["confirmed source"] --> s1["different prompt on the latest page"] --> s2["source on the older page"]
```

**same words do not transfer an unrelated note**

History

````text
{ sends:
   [ { receipt: 'own', text: 'Repeat', web: false },
     { receipt: 'other', text: 'Repeat', web: true },
     { receipt: 'none', text: 'Repeat', web: false } ] }
````

Model prediction

````text
[ { checkpoint: 'first: notes by message',
    value: [ [ 'local-user-2', '2.md' ], [ 'server-0', '0.md' ], [ 'server-1', null ], [ 'web-1', '1.md' ] ] },
  { checkpoint: 'first: local send order', value: [ '0.md', '1.md', '2.md' ] },
  { checkpoint: 'first: reply', value: [ 'Answer' ] },
  { checkpoint: 'replay: notes by message',
    value: [ [ 'local-user-2', '2.md' ], [ 'server-0', '0.md' ], [ 'server-1', null ], [ 'web-1', '1.md' ] ] },
  { checkpoint: 'replay: local send order', value: [ '0.md', '1.md', '2.md' ] },
  { checkpoint: 'replay: reply', value: [ 'Answer' ] },
  { checkpoint: 'after live receipts: notes by message',
    value: [ [ 'local-user-2', '2.md' ], [ 'server-0', '0.md' ], [ 'server-1', null ], [ 'web-1', '1.md' ] ] },
  { checkpoint: 'after live receipts: local send order', value: [ '0.md', '1.md', '2.md' ] },
  { checkpoint: 'after live receipts: reply', value: [ 'Newer answer' ] } ]
````

```mermaid
flowchart TD
    s0["first#58; notes by message"] --> s1["first#58; local send order"] --> s2["first#58; reply"] --> s3["replay#58; notes by message"] --> s4["replay#58; local send order"] --> s5["replay#58; reply"] --> s6["after live receipts#58; notes by message"] --> s7["after live receipts#58; local send order"] --> s8["after live receipts#58; reply"]
```

</details>

## stream.upsert

Completing a command updates its work details in place or appends a newly reported command. Neighboring commands keep their details and position. Missing final output does not erase streamed output.

**Example** — A [command record](../src/generated/app-server/v2/ThreadItem.ts) can lack final output. The test preserves streamed text for that ID even when the final output is empty. A different ID starts a separate item.

**Scope** — Generated histories, 100 draws per campaign plus fixed and constructed cases. Up to twelve commands with distinct IDs and one completion; no output may be represented as absent or empty.

**Faults used for calibration**

- missing output erases partial text

[Law and model](../tests/features/chat/domain/thread-stream/updates.model.ts) · [Oracle test](../tests/features/chat/domain/thread-stream/updates.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**completion omits output**

History

````text
{ ids: [ 1 ], previousOutput: 'partial', targetId: 1 }
````

Model prediction

````text
[ [ '1', 'command 1', '/work/1', 'Completed', 'completed', 'partial' ] ]
````

</details>

## stream.viewport

A pinned reader follows new content. A reader who has scrolled away keeps the same line in view when new content is appended or the last page of older history replaces the load-older control.

**Example** — [Interaction principles](design.md#interaction-principles). Append a response while the reader is scrolled up. Only a reader pinned to the bottom should follow it.

**Scope** — 6 enumerated histories. Two append heights and both reading modes, plus a final history page either taller or shorter than the control it replaces.

**Faults used for calibration**

- the final history page shifts the response away from the current reading position
- unpinned reader forced to bottom

[Law and model](../tests/features/chat/ui/thread-stream/flow-scroll.model.ts) · [Oracle test](../tests/features/chat/ui/thread-stream/flow-scroll.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 2**

History

````text
{ height: 120, kind: 'append', pinned: false }
````

Model prediction

````text
[ { checkpoint: 'pinned', value: 200 }, { checkpoint: 'append', value: 80 } ]
````

```mermaid
flowchart TD
    s0["pinned"] --> s1["append"]
```

**Case 6**

History

````text
{ height: 180, kind: 'last page' }
````

Model prediction

````text
[ { checkpoint: 'reading the current response', value: -28 },
  { checkpoint: 'after the final page of older history', value: -28 } ]
````

```mermaid
flowchart TD
    s0["reading the current response"] --> s1["after the final page of older history"]
```

</details>

## submission.fork-retry

The first accepted turn commits one replacement fork, even after retries. Archive the unchanged source only after acceptance. If the source advanced, could not be checked, or could not be archived, keep both conversations available and explain why.

**Example** — A failed first turn leaves the fork source intact. Even after acceptance the test expects a [source check](https://github.com/murashit/codex-panel/commit/f40107faf902dc529afeaf1f1308cf16731175f5) to protect newer work on the original.

**Scope** — Generated histories, 100 draws per campaign plus fixed and constructed cases. A fork explicitly prepared to replace its source. Zero to five failed direct or web turns, then acceptance. Ordinary forks do not request replacement.

**Faults used for calibration**

- retry archives the source before acknowledgement
- rejected turn archives the source
- an advanced source disappears from the list

[Law and model](../tests/features/chat/application/submission/submission-workflow.model.ts) · [Oracle test](../tests/features/chat/application/submission/submission-workflow.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**rejected web then direct retry**

History

````text
{ failures: [ { rejected: true, web: true }, { rejected: false, web: false } ], source: 'unchanged' }
````

Model prediction

````text
[ { checkpoint: 'retry', value: [ 'forked', [], [ 'forked', 'source' ] ] },
  { checkpoint: 'retry', value: [ 'forked', [], [ 'forked', 'source' ] ] },
  { checkpoint: 'awaiting acceptance', value: { archived: 0, visiblePrompt: true } },
  { checkpoint: 'accepted',
    value:
     { archive: [ [ 'source', false ] ],
       forksCreated: 1,
       submittedTo: [ 'forked', 'forked', 'forked' ],
       text: [ 'revised prompt' ],
       turnAccepted: true,
       visible: [ 'forked' ],
       warningIfNeeded: true } } ]
````

```mermaid
flowchart TD
    s0["retry"] --> s1["retry"] --> s2["awaiting acceptance"] --> s3["accepted"]
```

**source advances before acceptance**

History

````text
{ failures: [], source: 'advanced' }
````

Model prediction

````text
[ { checkpoint: 'awaiting acceptance', value: { archived: 0, visiblePrompt: true } },
  { checkpoint: 'accepted',
    value:
     { archive: [],
       forksCreated: 1,
       submittedTo: [ 'forked' ],
       text: [ 'revised prompt' ],
       turnAccepted: true,
       visible: [ 'forked', 'source' ],
       warningIfNeeded: true } } ]
````

```mermaid
flowchart TD
    s0["awaiting acceptance"] --> s1["accepted"]
```

</details>

## subscriptions.convergence

Serialize subscription updates across activation and reset. Successful replies converge to current panel demand without extra RPCs.

**Example** — A [subscription without a consumer](https://github.com/murashit/codex-panel/commit/64575a387580bad9ea56c29e09bf543789e251a5) is released. A reply between owners requires a new resume. A reply after the handoff serves the new owner. Resetting the connection requires fresh confirmation.

**Scope** — Generated histories, 200 draws per campaign plus fixed and constructed cases. Two panels and two threads, up to 60 events. Upstream-only interest permits either attachment state. The driver finishes activations, reconciles after failures and delivers successful replies before checking convergence. Exact RPC sequences cover simple handoffs and the four wire scenarios. For all generated interleavings, each request must still have a reason when issued.

**Faults used for calibration**

- a successful resume is repeated in the replacement connection
- one owner causes two sequential resume requests
- resumable owner lost its subscription
- handoff lost the release between panel owners

[Law and model](../tests/app-server/connection/thread-subscriptions.model.ts) · [Oracle test](../tests/app-server/connection/thread-subscriptions.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**a new connection needs its own resume**

History

````text
[ { kind: 'interest', mode: 'resume', panel: 0, thread: 'b' },
  { kind: 'complete', slot: 0, success: true },
  { kind: 'reset' },
  { kind: 'interest', mode: 'resume', panel: 0, thread: 'b' } ]
````

Model prediction

````text
{ methods: null, required: [ false, true ] }
````

**release-first / claim-second / resume-reply**

History

````text
[ { kind: 'interest', mode: 'resume', panel: 0, thread: 'a' },
  { kind: 'interest', mode: 'none', panel: 0, thread: 'a' },
  { kind: 'interest', mode: 'resume', panel: 1, thread: 'a' },
  { kind: 'complete', slot: 0, success: true } ]
````

Model prediction

````text
{ methods: [ [ 'thread/resume' ], [] ], required: [ true, false ] }
````

**release-first / resume-reply / claim-second with reconciliation**

History

````text
[ { kind: 'interest', mode: 'resume', panel: 0, thread: 'a' },
  { kind: 'reconcile' },
  { kind: 'interest', mode: 'none', panel: 0, thread: 'a' },
  { kind: 'reconcile' },
  { kind: 'complete', slot: 0, success: true },
  { kind: 'reconcile' },
  { kind: 'interest', mode: 'resume', panel: 1, thread: 'a' },
  { kind: 'reconcile' } ]
````

Model prediction

````text
{ methods: [ [ 'thread/resume', 'thread/unsubscribe', 'thread/resume' ], [] ],
  required: [ true, false ] }
````

**single resumable owner**

History

````text
[ { kind: 'interest', mode: 'resume', panel: 0, thread: 'b' } ]
````

Model prediction

````text
{ methods: [ [], [ 'thread/resume' ] ], required: [ false, true ] }
````

</details>

## threads.find-and-continue

A conversation beyond the first page can be found by title or by loading another page. A failed page leaves the current rows available. Opening the result restores its history and sends the next message to that conversation. With an unsent draft in the current panel, the Threads list and Ctrl+Enter use an available panel and preserve the draft. Enter in the picker opens the result in the current panel. Choosing a row from a panel’s own toolbar opens it in that panel.

**Example** — [Manage conversations](../README.md#manage-conversations). With an unsent draft, Ctrl+Enter opens the result in an available panel. Enter targets the current panel.

**Scope** — 5 enumerated histories. Two conversations on separate pages and two panels. The retry route has one rejected expansion.

**Faults used for calibration**

- the older conversation opens but the message goes to the recent one

[Law and model](../tests/find-conversation.model.ts) · [Oracle test](../tests/find-conversation.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'search'
````

Model prediction

````text
[ { checkpoint: 'first page', value: [] },
  { checkpoint: 'search results', value: [ 'Older research' ] },
  { checkpoint: 'chosen panel and remaining draft',
    value: { opened: 'A', panels: [ [ 'older', '' ], [ null, '' ] ] } },
  { checkpoint: 'continue',
    value: { opened: 'older', restored: true, sent: [ [ 'older', 'Continue the research' ] ] } } ]
````

```mermaid
flowchart TD
    s0["first page"] --> s1["search results"] --> s2["chosen panel and remaining draft"] --> s3["continue"]
```

</details>

## threads.visible-pagination

The catalog visits each cursor once, preserves the server order of visible interactive threads and reports cycles. A pinned scan stays in the selected vault and pinned section on every page.

**Example** — The [list cursor](../src/generated/app-server/v2/ThreadListResponse.ts) can lead to another match even if the current page has no visible rows. The test expects a repeated cursor to stop the scan to avoid looping.

**Scope** — Generated histories, 100 draws per campaign plus fixed and constructed cases. Two to eight sparse pages in active and archived inventories, plus a pinned scan with another page.

**Faults used for calibration**

- sparse page terminates scan

[Law and model](../tests/app-server/services/thread-pagination.model.ts) · [Oracle test](../tests/app-server/services/thread-pagination.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**empty intermediate page**

History

````text
{ cycleIndex: 0, inventory: 'archived', pages: [ [ 'interactive' ], [], [ 'subagent', 'interactive' ] ] }
````

Model prediction

````text
[ { checkpoint: 'request',
    value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', null, 'all sections', 'all projects' ] },
  { checkpoint: 'request',
    value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', 'cursor-1', 'all sections', 'all projects' ] },
  { checkpoint: 'request',
    value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', 'cursor-2', 'all sections', 'all projects' ] },
  { checkpoint: 'result', value: [ [ 'thread-0-0', 'thread-2-1' ], 0 ] },
  { checkpoint: 'request',
    value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', null, 'all sections', 'all projects' ] },
  { checkpoint: 'request',
    value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', 'cursor-1', 'all sections', 'all projects' ] },
  { checkpoint: 'request',
    value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', 'cursor-2', 'all sections', 'all projects' ] },
  { checkpoint: 'result', value: [ 'cycle', 0 ] } ]
````

```mermaid
flowchart TD
    s0["request"] --> s1["request"] --> s2["request"] --> s3["result"] --> s4["request"] --> s5["request"] --> s6["request"] --> s7["result"]
```

</details>

## title.editor-generation

A title suggestion requires an existing exchange, uses the selected conversation and stays in that row’s draft until saved. Archiving retires only that row; its late result cannot replace another editor.

**Example** — [Manage conversations](../README.md#manage-conversations). A generated suggestion is a draft for the original row. A different row must not inherit it when the original is archived.

**Scope** — 7 enumerated histories. An empty conversation and two rows with different completed exchanges, one after an unanswered request on an earlier page. Late success or rejection, and manual save after a history lookup or generation failure. No particular wording or model output is promised.

**Faults used for calibration**

- title suggested from the other conversation
- archived editor resurrected

[Law and model](../tests/features/threads/ui/thread-rename-editor.model.ts) · [Oracle test](../tests/features/threads/ui/thread-rename-editor.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
true
````

Model prediction

````text
[ { checkpoint: 'retired', value: true },
  { checkpoint: 'editors', value: [ false, 'editing', 'My unsaved title' ] } ]
````

```mermaid
flowchart TD
    s0["retired"] --> s1["editors"]
```

**Case 4**

History

````text
'suggest for orchard'
````

Model prediction

````text
[ { checkpoint: 'suggestion shown',
    value: { other: 'My draft', selected: 'Pruning apple trees', writes: [] } },
  { checkpoint: 'suggestion saved', value: [ [ 'orchard', 'Pruning apple trees' ] ] } ]
````

```mermaid
flowchart TD
    s0["suggestion shown"] --> s1["suggestion saved"]
```

</details>

## title.generation-ownership

A pending title belongs to its originating thread and job. A confirmed title, archive, deletion or disposal retires it, including a suggestion still waiting to publish; another thread and a newer job remain independent. An unsuccessful generation can be retried.

**Example** — [Which state wins](design.md#which-state-wins). A confirmed manual name wins even if a suggestion is already waiting to publish.

**Scope** — 14 enumerated histories. Two threads, including a finished suggestion waiting to save and one retired request that finishes during its replacement. A pending first-turn title uses its originating exchange after the panel switches; the native completion carries only the last answer or no items.

**Faults used for calibration**

- generated title overwrites a manual rename

[Law and model](../tests/features/threads/workflows/thread-auto-title-work.model.ts) · [Oracle test](../tests/features/threads/workflows/thread-auto-title-work.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ event: 'rename', id: 'thread' }
````

Model prediction

````text
[]
````

</details>

## title.naming-eligibility

Only an available conversation without a confirmed name may start automatic naming. Restoring availability does not discard its confirmed name.

**Example** — [Manual names take priority](https://github.com/murashit/codex-panel/commit/34aca42dc0630d6558691d30864a2c67d9d110d3) over automatic suggestions. The test applies this across archive and restore. Clearing the name makes it eligible again.

**Scope** — 6 enumerated histories. One thread across rename, archive, restore and upsert facts. Each request observes generation and the resulting thread/name/set call; ownership of outstanding work is checked separately.

**Faults used for calibration**

- restoration overwrites a manual title

[Law and model](../tests/features/threads/workflows/naming-eligibility.model.ts) · [Oracle test](../tests/features/threads/workflows/naming-eligibility.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
[ 'name', 'request', 'archive', 'request', 'restore', 'request' ]
````

Model prediction

````text
[ { checkpoint: 'after request', value: { generations: 0, writes: [] } },
  { checkpoint: 'after request', value: { generations: 0, writes: [] } },
  { checkpoint: 'after request', value: { generations: 0, writes: [] } } ]
````

```mermaid
flowchart TD
    s0["after request"] --> s1["after request"] --> s2["after request"]
```

</details>

## vault.write-lock

A pending write excludes its vault only. Queued writers get a turn in order after either success or failure.

**Example** — Queue three [writes to vault A](https://github.com/murashit/codex-panel/commit/d36d180d0996135f36361d4074e7af80d150eac5) and one to B. B can finish while A waits. The test expects the two waiting writers in A to proceed in order even if the first write fails.

**Scope** — 4 enumerated histories. Two vaults and three writes to the first; implicit and shared explicit keys. This observes concurrent access and handoff, not memory collection.

**Faults used for calibration**

- queued writer starts early

[Law and model](../tests/shared/vault/write-lock.model.ts) · [Oracle test](../tests/shared/vault/write-lock.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ fails: true, keyKind: 'explicit' }
````

Model prediction

````text
[ { checkpoint: 'independent', value: [ 'independent', [] ] },
  { checkpoint: 'second writing', value: [ 'next' ] },
  { checkpoint: 'settled', value: [ 'failed', 'next', 'third', [ 'next', 'third' ] ] } ]
````

```mermaid
flowchart TD
    s0["independent"] --> s1["second writing"] --> s2["settled"]
```

</details>

## workspace.open-intent

Opening a thread gives focus to the originally requested panel after activation and reveal. An obsolete open must not focus a replacement, steal focus from the panel where the user started typing, or create a panel after dismissal.

**Example** — [Which state wins](design.md#which-state-wins). Typing in another panel during a slow open must leave focus with the user.

**Scope** — 9 enumerated histories. All six orders of activation, reveal and replacement, typing in a second panel during a resume, and dismissing the only or one of two panels.

**Faults used for calibration**

- a replaced panel receives focus

[Law and model](../tests/workspace/panel-coordinator.model.ts) · [Oracle test](../tests/workspace/panel-coordinator.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ kind: 'focus', order: [ 'activate', 'reveal', 'replace' ] }
````

Model prediction

````text
[ { checkpoint: 'focused panels', value: [ 'original' ] } ]
````

</details>

## workspace.persistent-owner

Duplicate repair selects only panels that share a persistent thread. Prefer an attached owner, then the active leaf. Equally ranked leaves can keep either owner.

**Example** — [Which state wins](design.md#which-state-wins). Prefer a live owner over a deferred one. When neither live owner is active, either may survive.

**Scope** — Generated histories, 100 draws per campaign plus fixed and constructed cases. Layout of up to 30 panels, three persistent threads.

**Faults used for calibration**

- active detached leaf wins

[Law and model](../tests/workspace/panel-ownership.model.ts) · [Oracle test](../tests/workspace/panel-ownership.oracle.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**attached owner**

History

````text
{ activeIndex: 0,
  panels:
   [ { attached: false, threadId: 'a' },
     { attached: true, threadId: 'a' },
     { attached: true, threadId: 'a' } ] }
````

Model prediction

````text
[ [ 1, 2 ] ]
````

</details>

## workspace.repair-convergence

Repairing duplicate persistent panels leaves one owner and keeps it on the next repair. A materialized panel takes precedence over a deferred one; between attached panels the active one remains.

**Example** — [Which state wins](design.md#which-state-wins). Once duplicate panels have been repaired, repeating repair must keep the surviving owner.

**Scope** — 7 enumerated histories. Two leaves for one thread; all six materialization/repair orders and an explicit active selection. Broader rankings and ties belong to workspace.persistent-owner.

**Faults used for calibration**

- second repair changes ownership

[Law and model](../tests/workspace/panel-coordinator.model.ts) · [Oracle test](../tests/workspace/panel-coordinator.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
{ order: [ 'first', 'second', 'repair' ] }
````

Model prediction

````text
[ [ { checkpoint: 'owners', value: [ 'first' ] }, { checkpoint: 'repair again', value: [ 'first' ] } ],
  [ { checkpoint: 'owners', value: [ 'second' ] }, { checkpoint: 'repair again', value: [ 'second' ] } ] ]
````

</details>

## workspace.saved-layout

Restoring a saved layout displays the saved conversation or empty slot. In a live workspace one unavailable panel remains retryable without preventing use of an available panel; a closed workspace does not reopen it.

**Example** — [Which state wins](design.md#which-state-wins). One unavailable thread leaves the other saved panel usable. Retrying after the workspace closes cannot reopen it.

**Scope** — 3 enumerated histories. Two independent saved conversations, one refused load followed by a retry, or replacement by an empty saved slot. Host timing is controlled.

**Faults used for calibration**

- a failed panel delays the available conversation

[Law and model](../tests/workspace/panel-coordinator.model.ts) · [Oracle test](../tests/workspace/panel-coordinator.oracle.obsidian.test.ts)

<details>
<summary>Inspect inputs and model predictions</summary>

**Case 1**

History

````text
'open'
````

Model prediction

````text
[ { checkpoint: 'use available panel before retry', value: { open: [ 'second' ], sent: [ 'second' ] } },
  { checkpoint: 'restored panels', value: [ 'first', 'second' ] },
  { checkpoint: 'use recovered panel', value: [ 'second', 'first' ] } ]
````

```mermaid
flowchart TD
    s0["use available panel before retry"] --> s1["restored panels"] --> s2["use recovered panel"]
```

</details>
