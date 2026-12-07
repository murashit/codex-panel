# Oracle laws

For each law, compare the guarantee and its stated limits with the model’s prediction. The diagram shows the order of predicted checkpoints. The calibration list names faults the checker should catch.

Examples come from the histories named or indexed by calibrations. When none can be resolved, the catalog shows the first available history.

## archive.export-retry

Every successful Markdown write survives an archive failure; a retry chooses a new path. Only a successful archive invokes the completion callback.

**Authority:** README archive workflow, committed vault writes

**Limits:** Up to three failures followed by a successful retry.

**Case 2**

History

````text
1
````

Model prediction

````text
[ { checkpoint: 'attempt',
    value:
     [ { exportedPath: 'Archive/Archived Thread abcdef12.md', kind: 'failed', message: 'Archive failed.' },
       [ [ 'Archive/Archived Thread abcdef12.md', true ] ],
       0 ] },
  { checkpoint: 'attempt',
    value:
     [ { exportedPath: 'Archive/Archived Thread abcdef12 2.md', kind: 'archived' },
       [ [ 'Archive/Archived Thread abcdef12.md', true ], [ 'Archive/Archived Thread abcdef12 2.md', true ] ],
       1 ] } ]
````

```mermaid
flowchart TD
    s0["attempt"] --> s1["attempt"]
```

**Faults used for calibration**

- archive failure rolls back the exported note

[Law and model](../tests/features/threads/workflows/thread-mutation-commands.model.ts) · [Oracle test](../tests/features/threads/workflows/thread-mutation-commands.oracle.test.ts)

## catalog.outstanding-resumes

A confirmed name or pin change supersedes that field in later resume replies. Archived threads stay removed and other threads still publish.

**Authority:** docs/design.md — Which state wins; cbcd8366.

**Limits:** Two outstanding reads and up to two later facts, including a fact delivered during publication, two thread IDs.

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

**Faults used for calibration**

- late reply clears a confirmed pin
- caller receives the previous pin while the catalog is correct
- archived row resurrected

[Law and model](../tests/app-server/query/thread-catalog/outstanding-resumes.model.ts) · [Oracle test](../tests/app-server/query/thread-catalog/outstanding-resumes.oracle.test.ts)

## catalog.replace

Each replacement releases its own queued facts; independent publications may finish in either order.

**Authority:** docs/design.md — Which state wins

**Limits:** All six orders of two finishes and one batch renaming both children.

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

**Faults used for calibration**

- rename emitted twice

[Law and model](../tests/app-server/query/thread-catalog/replacement.model.ts) · [Oracle test](../tests/app-server/query/thread-catalog/replacement.oracle.test.ts)

## composer.attachment-ownership

After navigation only the current draft's attachment may populate the draft, settle its pending flag or notify an error.

**Authority:** docs/design.md — composer ownership

**Limits:** One transfer either side of navigation, including return to the same thread.

**Case 1**

History

````text
{ outcome: 'resolved', threadId: 'another-thread' }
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

**Faults used for calibration**

- old save changes the pending draft text
- late transfer clears pending

[Law and model](../tests/features/chat/application/composer/input-attachments.model.ts) · [Oracle test](../tests/features/chat/application/composer/input-attachments.oracle.test.ts)

## composer.citation-identity

Distinct captures survive rearrangement; damaged citation labels never select another source.

**Authority:** Composer selection reference contract

**Limits:** Up to six distinct excerpts from one source with common prefixes.

**shortest first**

History

````text
{ endings: [ '', '"bar' ], prefix: 'foo' }
````

Model prediction

````text
[ 'foo"bar', 'foo' ]
````

**Faults used for calibration**

- earlier excerpt mistaken for later capture

[Law and model](../tests/features/chat/application/composer/selection-context.model.ts) · [Oracle test](../tests/features/chat/application/composer/selection-context.oracle.test.ts)

## composer.draft-claim

Only the current claim may restore text. Failed current submissions restore the claimed text ahead of subsequent typing.

**Authority:** Composer draft ownership and recovery contract

**Limits:** Two claims and a stale settle between them.

**Case 1**

History

````text
'accepted'
````

Model prediction

````text
[ { checkpoint: 'claim', value: [ 'first message', '' ] },
  { checkpoint: 'next', value: 'next message' },
  { checkpoint: 'owner', value: [ true, true, '' ] },
  { checkpoint: 'settled', value: 'later message' } ]
````

```mermaid
flowchart TD
    s0["claim"] --> s1["next"] --> s2["owner"] --> s3["settled"]
```

**Faults used for calibration**

- old claim clears newer draft
- old claim restores text while the newer claim still owns the draft

[Law and model](../tests/features/chat/application/composer/input.model.ts) · [Oracle test](../tests/features/chat/application/composer/input.oracle.test.ts)

## connection.context-generation

An initialization retired by invalidation cannot publish metadata over its successor.

**Authority:** Runtime context ownership in docs/design.md

**Limits:** Both reply orders for two contexts.

**Case 1**

History

````text
true
````

Model prediction

````text
[ { checkpoint: 'current', value: [ 2, '/current' ] },
  { checkpoint: 'obsolete', value: [ 2, '/current' ] } ]
````

```mermaid
flowchart TD
    s0["current"] --> s1["obsolete"]
```

**Faults used for calibration**

- retired context replaces metadata

[Law and model](../tests/features/chat/application/connection/connection-coordinator.model.ts) · [Oracle test](../tests/features/chat/application/connection/connection-coordinator.oracle.test.ts)

## connection.request-routing

Exactly the first claiming live panel answers an inbound request, and the context rejects unclaimed requests.

**Authority:** App-server connection lease contract

**Limits:** Two claimants, both connection orders and disconnect orders.

**Case 1**

History

````text
{ lastFirst: true, reverse: true }
````

Model prediction

````text
[ { checkpoint: 'response', value: [ { answers: { note: { answers: [ 'b' ] } } } ] },
  { checkpoint: 'response', value: [ { answers: { note: { answers: [ 'b' ] } } } ] },
  { checkpoint: 'response', value: [ { code: -32601, unclaimed: true } ] } ]
````

```mermaid
flowchart TD
    s0["response"] --> s1["response"] --> s2["response"]
```

**Faults used for calibration**

- both claimants answer

[Law and model](../tests/app-server/connection/context-connection.model.ts) · [Oracle test](../tests/app-server/connection/context-connection.oracle.test.ts)

## connection.transport-generation

Connect callers share one generation. Only its running transport can deliver, a retired initialization cannot succeed, and reconnection survives old exits.

**Authority:** docs/design.md — retired runtime context

**Limits:** Up to sixty events with immediate, microtask and whole-turn boundaries.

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
    value: { addedByDuplicate: 0, current: 'none', deliveryDelta: 0, generation: 1, live: 1, running: false } },
  { checkpoint: 'boundary',
    value: { addedByDuplicate: 0, current: 'none', deliveryDelta: 0, generation: 1, live: 0, running: true } },
  { checkpoint: 'boundary',
    value: { addedByDuplicate: 0, current: 'none', deliveryDelta: 0, generation: 2, live: 1, running: false } },
  { checkpoint: 'boundary',
    value: { addedByDuplicate: 0, current: 'latest', deliveryDelta: 0, generation: 2, live: 1, running: true } },
  { checkpoint: 'boundary',
    value: { addedByDuplicate: 0, current: 'latest', deliveryDelta: 0, generation: 2, live: 1, running: false } },
  { checkpoint: 'boundary',
    value: { addedByDuplicate: 0, current: 'latest', deliveryDelta: 1, generation: 2, live: 1, running: true } },
  { checkpoint: 'callers', value: [ 'stale', 'stale', '/tmp/connection-2', '/tmp/connection-2' ] },
  { checkpoint: 'recovered', value: [ '/tmp/recovered', true, true, true, 0 ] },
  { checkpoint: 'closed', value: 0 } ]
````

```mermaid
flowchart TD
    s0["boundary"] --> s1["boundary"] --> s2["boundary"] --> s3["boundary"] --> s4["boundary"] --> s5["boundary"] --> s6["callers"] --> s7["recovered"] --> s8["closed"]
```

**disconnect between initialization continuations**

History

````text
[ { kind: 'connect', slot: 0 }, { join: false, kind: 'ready', retire: 'microtask', slot: 0 } ]
````

Model prediction

````text
[ { checkpoint: 'boundary',
    value: { addedByDuplicate: 0, current: 'none', deliveryDelta: 0, generation: 1, live: 1, running: false } },
  { checkpoint: 'boundary',
    value: { addedByDuplicate: 0, current: 'none', deliveryDelta: 0, generation: 1, live: 0, running: true } },
  { checkpoint: 'callers', value: [ 'stale', 'stale' ] },
  { checkpoint: 'recovered', value: [ '/tmp/recovered', true, true, true, 0 ] },
  { checkpoint: 'closed', value: 0 } ]
````

```mermaid
flowchart TD
    s0["boundary"] --> s1["boundary"] --> s2["callers"] --> s3["recovered"] --> s4["closed"]
```

**Faults used for calibration**

- active generation stopped and its notification lost
- only the first caller receives the successful initialization
- obsolete initialization accepted

[Law and model](../tests/app-server/connection/connection-manager.model.ts) · [Oracle test](../tests/app-server/connection/connection-manager.oracle.test.ts)

## conversation.activation

Only the most recently requested open may adopt a conversation and its history. If it fails, earlier replies still cannot take its place. Every successful resume records its shared thread fact.

**Authority:** docs/design.md — Which state wins

**Limits:** Two to eight overlapping selections with reordered successes and failures.

**return to A with an earlier A outstanding**

History

````text
{ choices: [ { fail: false, thread: 'a-0' }, { fail: true, thread: 'b-1' }, { fail: false, thread: 'a-0' } ],
  order: [ 2, 1, 0 ] }
````

Model prediction

````text
[ { checkpoint: 'reply', value: [ true, 'a-0', [ 'reply-2' ] ] },
  { checkpoint: 'reply', value: [ false, 'a-0', [ 'reply-2' ] ] },
  { checkpoint: 'reply', value: [ false, 'a-0', [ 'reply-2' ] ] },
  { checkpoint: 'side effects', value: [ [ 'a-0', 'a-0' ], 1, 0, 0 ] } ]
````

```mermaid
flowchart TD
    s0["reply"] --> s1["reply"] --> s2["reply"] --> s3["side effects"]
```

**Faults used for calibration**

- older selection overwrites the newer history

[Law and model](../tests/features/chat/application/threads/activation.model.ts) · [Oracle test](../tests/features/chat/application/threads/activation.oracle.test.ts)

## conversation.reconnect

A reconnect preserves distinct submissions, canonical identities and streamed text through late history and completion.

**Authority:** docs/design.md: keep conversation items recognizable as they move from a live response into history; PRs #386 and #387.

**Limits:** One reconnect, two equal-text submissions, both receipt orders and both settlement orders.

**history then refresh**

History

````text
{ firstReceipt: 'history', firstSettlement: 'refresh' }
````

Model prediction

````text
[ { checkpoint: 'submitted',
    value:
     [ { attachments: [],
         client: 'send',
         copy: 'Repeat',
         files: [],
         id: 'local-user-1',
         role: 'user',
         text: 'Repeat',
         turn: null } ] },
  { checkpoint: 'first receipt',
    value:
     [ { attachments: [],
         client: 'prior',
         copy: 'Repeat',
         files: [],
         id: 'previous',
         role: 'user',
         text: 'Repeat',
         turn: 'previous-turn' },
       { attachments: [],
         client: 'send',
         copy: 'Repeat',
         files: [],
         id: 'server',
         role: 'user',
         text: 'Repeat',
         turn: 'turn' },
       { attachments: [],
         client: null,
         copy: null,
         files: [],
         id: 'summary',
         role: 'assistant',
         text: 'Summary',
         turn: 'turn' } ] },
  { checkpoint: 'both receipts',
    value:
     [ { attachments: [],
         client: 'prior',
         copy: 'Repeat',
         files: [],
         id: 'previous',
         role: 'user',
         text: 'Repeat',
         turn: 'previous-turn' },
       { attachments: [],
         client: 'send',
         copy: 'Repeat',
         files: [],
         id: 'server',
         role: 'user',
         text: 'Repeat',
         turn: 'turn' },
       { attachments: [],
         client: null,
         copy: null,
         files: [],
         id: 'summary',
         role: 'assistant',
         text: 'Summary',
         turn: 'turn' } ] },
  { checkpoint: 'streaming',
    value:
     [ { attachments: [],
         client: 'prior',
         copy: 'Repeat',
         files: [],
         id: 'previous',
         role: 'user',
         text: 'Repeat',
         turn: 'previous-turn' },
       { attachments: [],
         client: 'send',
         copy: 'Repeat',
         files: [],
         id: 'server',
         role: 'user',
         text: 'Repeat',
         turn: 'turn' },
       { attachments: [],
         client: null,
         copy: null,
         files: [],
         id: 'summary',
         role: 'assistant',
         text: 'Summary',
         turn: 'turn' },
       { attachments: [],
         client: null,
         copy: null,
         files: [],
         id: 'answer',
         role: 'assistant',
         text: 'A',
         turn: 'turn' } ] },
  { checkpoint: 'disconnected',
    value:
     [ { attachments: [],
         client: 'prior',
         copy: 'Repeat',
         files: [],
         id: 'previous',
         role: 'user',
         text: 'Repeat',
         turn: 'previous-turn' },
       { attachments: [],
         client: 'send',
         copy: 'Repeat',
         files: [],
         id: 'server',
         role: 'user',
         text: 'Repeat',
         turn: 'turn' },
       { attachments: [],
         client: null,
         copy: null,
         files: [],
         id: 'summary',
         role: 'assistant',
         text: 'Summary',
         turn: 'turn' },
       { attachments: [],
         client: null,
         copy: null,
         files: [],
         id: 'answer',
         role: 'assistant',
         text: 'A',
         turn: 'turn' } ] },
  { checkpoint: 'restored', value: true },
  { checkpoint: 'obsolete read',
    value:
     { loading: true,
       rows:
        [ { attachments: [],
            client: 'prior',
            copy: 'Repeat',
            files: [],
            id: 'previous',
            role: 'user',
            text: 'Repeat',
            turn: 'previous-turn' },
          { attachments: [],
            client: 'send',
            copy: 'Repeat',
            files: [],
            id: 'server',
            role: 'user',
            text: 'Repeat',
            turn: 'turn' },
          { attachments: [],
            client: null,
            copy: null,
            files: [],
            id: 'summary',
            role: 'assistant',
            text: 'Summary',
            turn: 'turn' },
          { attachments: [],
            client: null,
            copy: null,
            files: [],
            id: 'answer',
            role: 'assistant',
            text: 'A',
            turn: 'turn' } ] } },
  { checkpoint: 'first settlement',
    value:
     { active: 'turn',
       rows:
        [ { attachments: [],
            client: 'prior',
            copy: 'Repeat',
            files: [],
            id: 'previous',
            role: 'user',
            text: 'Repeat',
            turn: 'previous-turn' },
          { attachments: [],
            client: 'send',
            copy: 'Repeat',
            files: [],
            id: 'server',
            role: 'user',
            text: 'Repeat',
            turn: 'turn' },
          { attachments: [],
            client: null,
            copy: null,
            files: [],
            id: 'summary',
            role: 'assistant',
            text: 'Summary',
            turn: 'turn' },
          { attachments: [],
            client: null,
            copy: null,
            files: [],
            id: 'answer',
            role: 'assistant',
            text: 'AB',
            turn: 'turn' } ] } },
  { checkpoint: 'settled',
    value:
     { active: null,
       rows:
        [ { attachments: [],
            client: 'prior',
            copy: 'Repeat',
            files: [],
            id: 'previous',
            role: 'user',
            text: 'Repeat',
            turn: 'previous-turn' },
          { attachments: [],
            client: 'send',
            copy: 'Repeat',
            files: [],
            id: 'server',
            role: 'user',
            text: 'Repeat',
            turn: 'turn' },
          { attachments: [],
            client: null,
            copy: null,
            files: [],
            id: 'summary',
            role: 'assistant',
            text: 'Summary',
            turn: 'turn' },
          { attachments: [],
            client: null,
            copy: null,
            files: [],
            id: 'answer',
            role: 'assistant',
            text: 'AB',
            turn: 'turn' } ] } } ]
````

```mermaid
flowchart TD
    s0["submitted"] --> s1["first receipt"] --> s2["both receipts"] --> s3["streaming"] --> s4["disconnected"] --> s5["restored"] --> s6["obsolete read"] --> s7["first settlement"] --> s8["settled"]
```

**Faults used for calibration**

- equal-text submissions incorrectly coalesced

[Law and model](../tests/features/chat/application/threads/conversation-lifecycle.model.ts) · [Oracle test](../tests/features/chat/application/threads/conversation-lifecycle.oracle.test.ts)

## conversation.turn-isolation

Each resumed conversation accepts only its current turn's deltas and terminal event.

**Authority:** docs/design.md — conversation ownership and turn scope

**Limits:** Two thread IDs, at most eight resumes and ten deliveries per visit.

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

**Faults used for calibration**

- stale completion closes the current turn

[Law and model](../tests/features/chat/application/state/turn-scope.model.ts) · [Oracle test](../tests/features/chat/application/state/turn-scope.oracle.test.ts)

## display.observer-lifetime

A late subscriber receives the current draft and then only distinct updates until it unsubscribes.

**Authority:** Panel display subscriptions

**Limits:** Subscription before or after the first update, followed by detachment.

**Case 1**

History

````text
true
````

Model prediction

````text
[ { checkpoint: 'before subscribing', value: '' },
  { checkpoint: 'delivered', value: [ 'first', 'second' ] } ]
````

```mermaid
flowchart TD
    s0["before subscribing"] --> s1["delivered"]
```

**Faults used for calibration**

- detached subscriber received update

[Law and model](../tests/features/chat/host/shell/state-selector.model.ts) · [Oracle test](../tests/features/chat/host/shell/state-selector.oracle.test.ts)

## fork.discard-consent

Only the explicit discard action authorizes loss of the draft. Closing always releases the dialog contents.

**Authority:** Draft preservation when returning to the source thread

**Limits:** Dismissal and both dialog buttons.

**Case 1**

History

````text
'close'
````

Model prediction

````text
[ { checkpoint: 'closed', value: [ false, 0 ] } ]
````

**Faults used for calibration**

- dismissal discarded draft

[Law and model](../tests/features/chat/host/composer/fork-discard.model.ts) · [Oracle test](../tests/features/chat/host/composer/fork-discard.oracle.obsidian.test.ts)

## goals.cache-notification

A goal notification is authoritative over an already pending read, including a rejected read.

**Authority:** Thread goal query public subscription contract

**Limits:** Update or clear, then late success or failure.

**Case 1**

History

````text
{ notification: 'updated', staleRead: 'resolves' }
````

Model prediction

````text
[ { checkpoint: 'settled',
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
         null ] ] } ]
````

**Faults used for calibration**

- late read resurrects prior goal

[Law and model](../tests/app-server/query/thread-goal-queries.model.ts) · [Oracle test](../tests/app-server/query/thread-goal-queries.oracle.test.ts)

## goals.pending-save

A successful save closes only the editor that submitted an unchanged draft; later edits, reopened editors and failed saves keep their draft.

**Authority:** Goal editor save and retry contract

**Limits:** One save interrupted by an edit or a same-text reopen.

**Case 3**

History

````text
'reopened'
````

Model prediction

````text
{ objectiveDraft: 'Draft A' }
````

**Faults used for calibration**

- save closes a newer editor

[Law and model](../tests/features/chat/application/threads/goal-commands.model.ts) · [Oracle test](../tests/features/chat/application/threads/goal-commands.oracle.test.ts)

## history.refresh

A stale history page cannot publish its cursor or displace a live completion.

**Authority:** Conversation history and refresh contract

**Limits:** All orders of two replies and one live completion.

**Case 5**

History

````text
{ order: [ 'live', 'first', 'latest' ] }
````

Model prediction

````text
[ { checkpoint: 'live', value: { cursor: null, loading: true, rows: [ [ 'answer', 'Hello' ] ] } },
  { checkpoint: 'first', value: { cursor: null, loading: true, rows: [ [ 'answer', 'Hello' ] ] } },
  { checkpoint: 'latest',
    value: { cursor: 'latest', loading: false, rows: [ [ 'page', 'latest' ], [ 'answer', 'Hello' ] ] } } ]
````

```mermaid
flowchart TD
    s0["live"] --> s1["first"] --> s2["latest"]
```

**Case 1**

History

````text
{ order: [ 'first', 'latest', 'live' ] }
````

Model prediction

````text
[ { checkpoint: 'first', value: { cursor: null, loading: true, rows: [] } },
  { checkpoint: 'latest', value: { cursor: 'latest', loading: false, rows: [ [ 'page', 'latest' ] ] } },
  { checkpoint: 'live',
    value: { cursor: 'latest', loading: false, rows: [ [ 'page', 'latest' ], [ 'answer', 'Hello' ] ] } } ]
````

```mermaid
flowchart TD
    s0["first"] --> s1["latest"] --> s2["live"]
```

**Faults used for calibration**

- obsolete page temporarily removes the live answer
- stale refresh publishes an old cursor

[Law and model](../tests/features/chat/application/threads/history-controller.model.ts) · [Oracle test](../tests/features/chat/application/threads/history-controller.oracle.test.ts)

## inbound.child-answer

Respond once to the original child request and attach the visible result to its original parent turn, including when newer work starts.

**Authority:** Conversation turn and subagent request ownership

**Limits:** An old answer delivered during the next running turn or a subsequent optimistic start.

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

**Faults used for calibration**

- a second answer is visible under the newer turn
- answer moves into newer turn

[Law and model](../tests/features/chat/app-server/inbound/handler.model.ts) · [Oracle test](../tests/features/chat/app-server/inbound/handler.oracle.test.ts)

## inventory.thread-scope

Plugin inventory is shared and MCP status reads coalesce per thread.

**Authority:** Tool inventory query cache scope

**Limits:** Overlapping reads of one thread and a later read of the same or another thread.

**Case 1**

History

````text
'thread-a'
````

Model prediction

````text
[ { checkpoint: 'reads', value: [ 1, [ 'thread-a' ] ] } ]
````

**Faults used for calibration**

- duplicate read started

[Law and model](../tests/app-server/query/tool-inventory-queries.model.ts) · [Oracle test](../tests/app-server/query/tool-inventory-queries.oracle.test.ts)

## lifetime.retirement

Disposal permanently aborts the current signal. Only reactivation after disposal creates a new signal.

**Authority:** OwnerLifetime contract; docs/design.md — Which state wins.

**Limits:** One lifetime, all sequences up to five events.

**dispose/activate**

History

````text
[ 'dispose', 'activate' ]
````

Model prediction

````text
[ { checkpoint: 'initial', value: [ 0, [ false ] ] },
  { checkpoint: 'dispose', value: [ 0, [ true ] ] },
  { checkpoint: 'activate', value: [ 1, [ true, false ] ] } ]
````

```mermaid
flowchart TD
    s0["initial"] --> s1["dispose"] --> s2["activate"]
```

**Faults used for calibration**

- retired signal reactivated

[Law and model](../tests/shared/async/owner-lifetime.model.ts) · [Oracle test](../tests/shared/async/owner-lifetime.oracle.test.ts)

## metadata.observer-lifetime

Disposal releases observers exactly once and late resource settlement does not notify a retired listener.

**Authority:** Query scope and metadata observer contract

**Limits:** Late fulfillment and rejection.

**Case 1**

History

````text
true
````

Model prediction

````text
[ { checkpoint: 'dispose returned', value: 1 }, { checkpoint: 'disposed', value: [ 1, 0 ] } ]
````

```mermaid
flowchart TD
    s0["dispose returned"] --> s1["disposed"]
```

**Faults used for calibration**

- late metadata published
- disposal returns before releasing the observer

[Law and model](../tests/app-server/query/metadata-queries.model.ts) · [Oracle test](../tests/app-server/query/metadata-queries.oracle.test.ts)

## receipts.revision-ownership

A newer receipt wins over captured metadata reads and read acknowledgements.

**Authority:** Read receipt state contract

**Limits:** Two notifications and two stale completions, including an unread later notification.

**Case 1**

History

````text
false
````

Model prediction

````text
[ { checkpoint: 'read', value: { revision: 'newer', unread: true } },
  { checkpoint: 'updates', value: 3 },
  { checkpoint: 'ack', value: { revision: 'newest', unread: false } } ]
````

```mermaid
flowchart TD
    s0["read"] --> s1["updates"] --> s2["ack"]
```

**Faults used for calibration**

- stale acknowledgement replaces the newer receipt

[Law and model](../tests/features/chat/host/session/thread-read-state.model.ts) · [Oracle test](../tests/features/chat/host/session/thread-read-state.oracle.test.ts)

## reference.dialogue-budget

Keep the newest complete turns that fit in 18,000 UTF-8 bytes, counting the separators between them. Truncate the newest turn if it alone exceeds the budget.

**Authority:** Panel's /refer dialogue budget

**Limits:** One to three turns measured after formatting. The reference header is outside the dialogue budget.

**Case 4**

History

````text
[ 9000, 9000 ]
````

Model prediction

````text
{ complete: [ 2 ], included: [ 2 ], truncated: false, withinBudget: true }
````

**Faults used for calibration**

- two full turns exceed the limit by their separator

[Law and model](../tests/features/chat/domain/threads/reference-context.model.ts) · [Oracle test](../tests/features/chat/domain/threads/reference-context.oracle.test.ts)

## requests.optional-deadline

Only edits extend the displayed deadline. Timeout replies once through the latest responder and discards the expired draft.

**Authority:** Optional user-input deadline contract

**Limits:** One request, up to twelve edits and replays.

**replay after edit**

History

````text
[ [ 'edit', 500 ], [ 'replay', 100 ] ]
````

Model prediction

````text
[ { checkpoint: 'deadline', value: 120500 },
  { checkpoint: 'deadline', value: 120500 },
  { checkpoint: 'before timeout', value: [ [], [] ] },
  { checkpoint: 'expired', value: [ [ [], [ [ { answers: {} } ] ] ], 0 ] },
  { checkpoint: 'late draft', value: null } ]
````

```mermaid
flowchart TD
    s0["deadline"] --> s1["deadline"] --> s2["before timeout"] --> s3["expired"] --> s4["late draft"]
```

**Faults used for calibration**

- expired replay also answers the retired responder
- replay extends deadline

[Law and model](../tests/features/chat/host/thread-stream/optional-deadline.model.ts) · [Oracle test](../tests/features/chat/host/thread-stream/optional-deadline.oracle.test.ts)

## rewrite.editor-target

Changing or replacing the selected file or editing the target retires the proposal permanently. A fresh selection may be rewritten.

**Authority:** README selection rewrite and editor invalidation contract

**Limits:** Changed or restored selection, replaced file and renamed file.

**Case 2**

History

````text
'restored'
````

Model prediction

````text
[ { checkpoint: 'invalid', value: [ 'Revise this sentence.', true, 1, true, true ] },
  { checkpoint: 'new selection', value: [ 2, true ] },
  { checkpoint: 'apply', value: [ 'Recovered rewrite.', false ] } ]
````

```mermaid
flowchart TD
    s0["invalid"] --> s1["new selection"] --> s2["apply"]
```

**Faults used for calibration**

- stale proposal edits a restored selection

[Law and model](../tests/features/selection-rewrite/selection-rewrite-command.model.ts) · [Oracle test](../tests/features/selection-rewrite/selection-rewrite-command.oracle.obsidian.test.ts)

## rewrite.generation

Only the current generation supplies preview and final text. Each retry starts a fresh attempt after success or failure.

**Authority:** README selection rewrite and retry workflow

**Limits:** Two attempts, including late progress from each settled attempt.

**Case 1**

History

````text
[ 'success', 'success' ]
````

Model prediction

````text
[ { checkpoint: 'progress', value: [ 'generating', '0', null ] },
  { checkpoint: 'settlement', value: [ 'preview', '', 'replacement 0' ] },
  { checkpoint: 'progress', value: [ 'generating', '1', null ] },
  { checkpoint: 'settlement', value: [ 'preview', '', 'replacement 1' ] } ]
````

```mermaid
flowchart TD
    s0["progress"] --> s1["settlement"] --> s2["progress"] --> s3["settlement"]
```

**Faults used for calibration**

- retired generation overwrites preview

[Law and model](../tests/features/selection-rewrite/rewrite-session.model.ts) · [Oracle test](../tests/features/selection-rewrite/rewrite-session.oracle.test.ts)

## rpc.request-settlement

The first reply, deadline, or disconnect settles the caller. Only repeated replies on a live transport are reported as orphans.

**Authority:** JSON-RPC client response and transport lifetime contract

**Limits:** One request with a 10 ms deadline and a repeated reply. Events begin at 9 ms and cover all six orderings.

**Case 1**

History

````text
{ order: [ 'reply', 'deadline', 'disconnect' ] }
````

Model prediction

````text
[ [ 'fulfilled', { dataBase64: 'ZmlsZQ==' } ], [ 'orphan' ], 0 ]
````

**Case 3**

History

````text
{ order: [ 'deadline', 'reply', 'disconnect' ] }
````

Model prediction

````text
[ [ 'rejected', 'Codex app-server request timed out: fs/readFile' ], [ 'orphan' ], 0 ]
````

**Faults used for calibration**

- a reply before its deadline is rejected as timed out
- a late reply overrides the timeout

[Law and model](../tests/app-server/connection/rpc-deadline.model.ts) · [Oracle test](../tests/app-server/connection/rpc-deadline.oracle.test.ts)

## rpc.structured-result

The final nonblank agent answer is identical whether delivered as items or a completion snapshot, including completion before acknowledgement.

**Authority:** Private structured turn output contract

**Limits:** Up to twelve items, unrelated thread output and both acknowledgement orders.

**plan and blank after final answer**

History

````text
{ completionFirst: true,
  entries:
   [ { kind: 'agent', text: ' answer ' }, { kind: 'plan', text: 'plan' }, { kind: 'agent', text: '  ' } ] }
````

Model prediction

````text
[ { checkpoint: 'streamed', value: 'answer' }, { checkpoint: 'snapshot', value: 'answer' } ]
````

```mermaid
flowchart TD
    s0["streamed"] --> s1["snapshot"]
```

**Faults used for calibration**

- blank or plan replaces the answer

[Law and model](../tests/app-server/services/structured-output.model.ts) · [Oracle test](../tests/app-server/services/structured-output.oracle.test.ts)

## rpc.structured-turn-settlement

Result delivery requires both an accepted start and completion before abort. Settlement disconnects exactly once and suppresses late progress.

**Authority:** Ephemeral structured turn port contract

**Limits:** All six delivery orders for one turn.

**Case 1**

History

````text
{ order: [ 'reply', 'completion', 'abort' ] }
````

Model prediction

````text
{ disconnects: 1, outcome: [ 'fulfilled', '{"ok":true}' ], progress: [] }
````

**Faults used for calibration**

- double disconnect

[Law and model](../tests/app-server/services/ephemeral-structured-turn.model.ts) · [Oracle test](../tests/app-server/services/ephemeral-structured-turn.oracle.test.ts)

## runtime.confirmed-rename

A confirmed rename remains visible in the catalog and reopened panel even when an older captured resume reply arrives later.

**Authority:** docs/design.md — successful actions are visible wherever the thread appears

**Limits:** Two delivery orders with one captured RPC response and one rename notification.

**Case 1**

History

````text
true
````

Model prediction

````text
[ { checkpoint: 'notification', value: 'After' },
  { checkpoint: 'settled', value: [ 'After', 'Codex: After' ] } ]
````

```mermaid
flowchart TD
    s0["notification"] --> s1["settled"]
```

**Faults used for calibration**

- stale resume rolls back visible name

[Law and model](../tests/plugin-runtime.integration.model.ts) · [Oracle test](../tests/plugin-runtime.integration.oracle.obsidian.test.ts)

## runtime.intent-ownership

A reply for a retired incarnation cannot settle a newer settings intent, even after returning to the same thread.

**Authority:** docs/design.md — runtime context ownership

**Limits:** Late success and rejection after returning to the same ID.

**Case 1**

History

````text
'accepted'
````

Model prediction

````text
[ false, 'thread', null, { kind: 'set', value: 'gpt-5.5' }, [] ]
````

**Faults used for calibration**

- older reply clears the new intent

[Law and model](../tests/features/chat/application/runtime/settings-commands.model.ts) · [Oracle test](../tests/features/chat/application/runtime/settings-commands.oracle.test.ts)

## runtime.picker-lifetime

Opening a native picker replaces the previous instance. Runtime disposal closes exactly the current picker.

**Authority:** Execution runtime ownership

**Limits:** One to three consecutive opens followed by disposal.

**Case 1**

History

````text
1
````

Model prediction

````text
[ { checkpoint: 'open', value: [ 1, [] ] }, { checkpoint: 'disposed', value: [ 0 ] } ]
````

```mermaid
flowchart TD
    s0["open"] --> s1["disposed"]
```

**Faults used for calibration**

- disposal leaves current picker open

[Law and model](../tests/execution-runtime.model.ts) · [Oracle test](../tests/execution-runtime.oracle.obsidian.test.ts)

## runtime.settings-confirmation

An acknowledged change consumes its intent only if the connection has remained live and the latest settings still match when the caller resumes.

**Authority:** Thread settings confirmation and retry contract

**Limits:** One thread, one model change, and a notification burst with optional connection loss and restoration before or after acknowledgement.

**Case 1**

History

````text
{ ackFirst: true, afterMatch: 'superseded' }
````

Model prediction

````text
{ accepted: false, active: 'other', pending: { kind: 'set', value: 'requested' } }
````

**Faults used for calibration**

- transient match clears intent after ACK

[Law and model](../tests/features/chat/application/runtime/settings-confirmation.model.ts) · [Oracle test](../tests/features/chat/application/runtime/settings-confirmation.oracle.test.ts)

## selection.editor-ownership

Only the foreground panel paints its retained editor selection. Closing a panel releases its own highlight.

**Authority:** Panel ownership and Obsidian editor selection contract

**Limits:** Two retained selections, foreground switches and both owner lifetimes.

**Case 1**

History

````text
true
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

**Faults used for calibration**

- first owner disposal removes both highlights

[Law and model](../tests/features/chat/host/obsidian/vault-composer-context-reference-provider.model.ts) · [Oracle test](../tests/features/chat/host/obsidian/vault-composer-context-reference-provider.oracle.obsidian.test.ts)

## settings.concurrent-edits

Concurrent external reload and local edits to distinct preferences preserve every confirmed field in memory and storage.

**Authority:** af7a667e, external settings update contract

**Limits:** Two disjoint UI edits and one external read in all six orders.

**Case 1**

History

````text
{ before: 0, keys: [ 'showToolbar', 'newConversationsEphemeral' ] }
````

Model prediction

````text
[ { codexPath: 'external-codex', newConversationsEphemeral: true, showToolbar: false },
  { codexPath: 'external-codex', newConversationsEphemeral: true, showToolbar: false } ]
````

**Faults used for calibration**

- stale storage overwrites UI edit

[Law and model](../tests/settings/external-reload.model.ts) · [Oracle test](../tests/settings/external-reload.oracle.obsidian.test.ts)

## settings.focused-input

A focused native input preserves the unsaved draft across external changes; unmount releases its commit listeners.

**Authority:** Settings editing contract

**Limits:** Both blur and Enter commit; IME composition and stale events after unmount.

**Case 1**

History

````text
'blur'
````

Model prediction

````text
[ { checkpoint: 'editing', value: [ ' draft ', [] ] },
  { checkpoint: 'commit', value: [ 'draft', [ 'draft' ] ] },
  { checkpoint: 'retired', value: [ 'draft' ] } ]
````

```mermaid
flowchart TD
    s0["editing"] --> s1["commit"] --> s2["retired"]
```

**Faults used for calibration**

- external update replaces focused draft

[Law and model](../tests/settings/controls.model.ts) · [Oracle test](../tests/settings/controls.oracle.obsidian.test.tsx)

## settings.hook-view

A pending hook write notifies only a reopened view of the same resource generation.

**Authority:** Settings view and execution context lifetimes

**Limits:** Hidden or reopened view with or without resource replacement.

**Case 1**

History

````text
{ reopened: true, replaced: true }
````

Model prediction

````text
[ { checkpoint: 'pending', value: 'idle' }, { checkpoint: 'settled', value: [ [], 'idle' ] } ]
````

```mermaid
flowchart TD
    s0["pending"] --> s1["settled"]
```

**Faults used for calibration**

- retired hook write notifies replacement

[Law and model](../tests/settings/host/tab-resources.model.ts) · [Oracle test](../tests/settings/host/tab-resources.oracle.test.ts)

## settings.secret-edit

A corrupt mapping is recoverable. Linking validates the selected secret again at commit time and saves only its ID.

**Authority:** Obsidian keychain mapping editor contract

**Limits:** Secret stays available or disappears and is replaced while the editor is open.

**Case 1**

History

````text
true
````

Model prediction

````text
[ { checkpoint: 'reset', value: [] },
  { checkpoint: 'first save', value: [] },
  { checkpoint: 'failure shown', value: true },
  { checkpoint: 'saved', value: [ { name: 'TOKEN', secretId: 'second' } ] } ]
````

```mermaid
flowchart TD
    s0["reset"] --> s1["first save"] --> s2["failure shown"] --> s3["saved"]
```

**Faults used for calibration**

- deleted keychain ID persisted

[Law and model](../tests/settings/host/tab.model.ts) · [Oracle test](../tests/settings/host/tab.oracle.obsidian.test.ts)

## settings.storage

Save only supported preference fields and skip rewriting only an exact canonical record.

**Authority:** Existing settings preferences round-trip contract.

**Limits:** One fully customized configuration and three persisted forms.

**Case 1**

History

````text
'legacy'
````

Model prediction

````text
[ { archiveExportEnabled: true,
    archiveExportFilenameTemplate: '{{title}} {{shortId}}.md',
    archiveExportFolderTemplate: 'Codex Archives/{{date}}',
    archiveExportTags: 'codex, archive',
    attachmentFolder: 'Codex Uploads',
    codexPath: '/usr/local/bin/codex',
    newConversationsEphemeral: true,
    referenceActiveNoteOnSend: true,
    rewriteSelectionEffort: 'minimal',
    rewriteSelectionModel: 'rewrite-model',
    scrollThreadFromComposerEdges: true,
    sendShortcut: 'mod-enter',
    showToolbar: false,
    threadNamingEffort: 'low',
    threadNamingModel: 'naming-model' },
  false ]
````

**Faults used for calibration**

- legacy fields accepted

[Law and model](../tests/settings/preferences-storage.model.ts) · [Oracle test](../tests/settings/preferences-storage.oracle.test.ts)

## stream.chunk-boundaries

Assistant, plan and tool text preserve every chunk in arrival order, without changing their established identities.

**Authority:** Conversation stream delivery contract

**Limits:** Up to ten Unicode chunks per source.

**split plan tag**

History

````text
[ '<proposed_', 'plan>\nWork', '\n</proposed_plan>' ]
````

Model prediction

````text
[ { checkpoint: 'chunk',
    value:
     [ [ 'rendered-assistant', 'assistant', 'assistantResponse', 'turn', 'start<proposed_' ],
       [ 'plan', 'plan', 'proposedPlan', 'turn', '<proposed_' ],
       [ 'tool', 'tool', 'turn', '<proposed_' ] ] },
  { checkpoint: 'chunk',
    value:
     [ [ 'rendered-assistant', 'assistant', 'assistantResponse', 'turn', 'start<proposed_plan>\nWork' ],
       [ 'plan', 'plan', 'proposedPlan', 'turn', '<proposed_plan>\nWork' ],
       [ 'tool', 'tool', 'turn', '<proposed_plan>\nWork' ] ] },
  { checkpoint: 'chunk',
    value:
     [ [ 'rendered-assistant',
         'assistant',
         'assistantResponse',
         'turn',
         'start<proposed_plan>\nWork\n</proposed_plan>' ],
       [ 'plan', 'plan', 'proposedPlan', 'turn', '<proposed_plan>\nWork\n</proposed_plan>' ],
       [ 'tool', 'tool', 'turn', '<proposed_plan>\nWork\n</proposed_plan>' ] ] } ]
````

```mermaid
flowchart TD
    s0["chunk"] --> s1["chunk"] --> s2["chunk"]
```

**Faults used for calibration**

- final chunk lost

[Law and model](../tests/features/chat/domain/thread-stream/streaming-items.model.ts) · [Oracle test](../tests/features/chat/domain/thread-stream/streaming-items.oracle.test.ts)

## stream.fork-menu

An outside click dismisses the fork menu without forking. Choosing a fork sends the selected turn and archive choice exactly once.

**Authority:** Thread stream fork actions

**Limits:** Two completed turns. Open, dismiss and choose a fork from each answer, with both archive choices in both orders.

**Case 1**

History

````text
true
````

Model prediction

````text
[ { checkpoint: 'open', value: [ true, [] ] },
  { checkpoint: 'dismissed', value: [ false, [] ] },
  { checkpoint: 'chosen', value: [ false, [ [ 'thread', 'turn-1', true ] ] ] },
  { checkpoint: 'chosen',
    value: [ false, [ [ 'thread', 'turn-1', true ], [ 'thread', 'turn-2', false ] ] ] } ]
````

```mermaid
flowchart TD
    s0["open"] --> s1["dismissed"] --> s2["chosen"] --> s3["chosen"]
```

**Faults used for calibration**

- dismissal dispatches a fork

[Law and model](../tests/features/chat/ui/thread-stream/rendering/blocks-and-messages.model.ts) · [Oracle test](../tests/features/chat/ui/thread-stream/rendering/blocks-and-messages.oracle.obsidian.test.tsx)

## stream.snapshot-identity

Canonical echoes replace their own optimistic send, retain its context, and applying the same snapshot twice preserves all rows.

**Authority:** README conversation stream, clientId reconciliation

**Limits:** Up to twenty sends including repeated text and pending web inputs.

**three identical texts**

History

````text
[ { observed: true, pending: false, text: 'same' },
  { observed: true, pending: true, text: 'same' },
  { observed: false, pending: false, text: 'same' } ]
````

Model prediction

````text
[ { checkpoint: 'first',
    value:
     [ { clientId: 'local-user-0',
         contextAttachments: [ { detail: 'same', label: 'Context 0' } ],
         copyText: 'same',
         dialogueKind: 'user',
         id: 'server-0',
         kind: 'dialogue',
         referencedFiles: [ { name: 'Note 0', path: '0.md' } ],
         role: 'user',
         text: 'same',
         turnId: 'turn' },
       { clientId: 'local-user-1',
         contextAttachments: [ { detail: 'same', label: 'Context 1' } ],
         copyText: 'same',
         dialogueKind: 'user',
         id: 'server-1',
         kind: 'dialogue',
         referencedFiles: [ { name: 'Note 1', path: '1.md' } ],
         role: 'user',
         text: 'same',
         turnId: 'turn' },
       { clientId: 'local-user-2',
         contextAttachments: [ { detail: 'same', label: 'Context 2' } ],
         copyText: 'same',
         dialogueKind: 'user',
         id: 'local-user-2',
         kind: 'dialogue',
         provenance: { channel: 'optimistic', interaction: 'prompt', source: 'localUser', sourceId: 'local-user-2' },
         referencedFiles: [ { name: 'Note 2', path: '2.md' } ],
         role: 'user',
         text: 'same',
         turnId: 'turn' },
       { dialogueKind: 'assistantResponse',
         dialogueState: 'completed',
         id: 'assistant',
         kind: 'dialogue',
         role: 'assistant',
         text: 'done',
         turnId: 'turn' } ] },
  { checkpoint: 'replayed',
    value:
     [ { clientId: 'local-user-0',
         contextAttachments: [ { detail: 'same', label: 'Context 0' } ],
         copyText: 'same',
         dialogueKind: 'user',
         id: 'server-0',
         kind: 'dialogue',
         referencedFiles: [ { name: 'Note 0', path: '0.md' } ],
         role: 'user',
         text: 'same',
         turnId: 'turn' },
       { clientId: 'local-user-1',
         contextAttachments: [ { detail: 'same', label: 'Context 1' } ],
         copyText: 'same',
         dialogueKind: 'user',
         id: 'server-1',
         kind: 'dialogue',
         referencedFiles: [ { name: 'Note 1', path: '1.md' } ],
         role: 'user',
         text: 'same',
         turnId: 'turn' },
       { clientId: 'local-user-2',
         contextAttachments: [ { detail: 'same', label: 'Context 2' } ],
         copyText: 'same',
         dialogueKind: 'user',
         id: 'local-user-2',
         kind: 'dialogue',
         provenance: { channel: 'optimistic', interaction: 'prompt', source: 'localUser', sourceId: 'local-user-2' },
         referencedFiles: [ { name: 'Note 2', path: '2.md' } ],
         role: 'user',
         text: 'same',
         turnId: 'turn' },
       { dialogueKind: 'assistantResponse',
         dialogueState: 'completed',
         id: 'assistant',
         kind: 'dialogue',
         role: 'assistant',
         text: 'done',
         turnId: 'turn' } ] } ]
````

```mermaid
flowchart TD
    s0["first"] --> s1["replayed"]
```

**Faults used for calibration**

- identical sends coalesced

[Law and model](../tests/features/chat/domain/thread-stream/turn-snapshot.model.ts) · [Oracle test](../tests/features/chat/domain/thread-stream/turn-snapshot.oracle.test.ts)

## stream.upsert

An upsert preserves row order and unrelated item values and retains partial output when completion omits it.

**Authority:** Conversation item update contract

**Limits:** Up to twelve existing distinct IDs and one completion.

**completion omits output**

History

````text
{ ids: [ 1 ], nextOutput: '', previousOutput: 'partial', targetId: 1 }
````

Model prediction

````text
{ rows: [ [ '1', 'Completed', 'completed', 'partial' ] ], unchanged: true }
````

**Faults used for calibration**

- empty completion erases partial text

[Law and model](../tests/features/chat/domain/thread-stream/updates.model.ts) · [Oracle test](../tests/features/chat/domain/thread-stream/updates.oracle.test.ts)

## stream.viewport

A pinned reader follows new content; scrolling away preserves the reading position.

**Authority:** docs/design.md — preserve the reader’s place

**Limits:** Two append heights and both reading modes.

**Case 2**

History

````text
{ height: 120, pinned: false }
````

Model prediction

````text
[ { checkpoint: 'pinned', value: [ 200, false ] }, { checkpoint: 'append', value: [ 80, false ] } ]
````

```mermaid
flowchart TD
    s0["pinned"] --> s1["append"]
```

**Faults used for calibration**

- unpinned reader forced to bottom

[Law and model](../tests/features/chat/ui/thread-stream/flow-scroll.model.ts) · [Oracle test](../tests/features/chat/ui/thread-stream/flow-scroll.oracle.test.ts)

## submission.fork-retry

A rejected first turn retains the created fork. Retrying publishes only one fork and archives its source exactly once after acceptance.

**Authority:** README — deferred fork and archive

**Limits:** One to five failed direct or web submissions, then acceptance.

**rejected web then direct retry**

History

````text
[ { rejected: true, web: true }, { rejected: false, web: false } ]
````

Model prediction

````text
[ { checkpoint: 'retry', value: [ 'forked', null, [], [ false ] ] },
  { checkpoint: 'retry', value: [ 'forked', null, [], [ false ] ] },
  { checkpoint: 'awaiting acceptance', value: 0 },
  { checkpoint: 'accepted',
    value:
     [ true,
       1,
       [ 'forked', 'forked', 'forked' ],
       [ [ 'source', 'create' ], [ 'source', 'retry' ], [ 'source', 'retry' ] ],
       [ [ 'source', false ] ] ] } ]
````

```mermaid
flowchart TD
    s0["retry"] --> s1["retry"] --> s2["awaiting acceptance"] --> s3["accepted"]
```

**Faults used for calibration**

- retry archives the source before acknowledgement
- rejected turn archives the source

[Law and model](../tests/features/chat/application/submission/submission-workflow.model.ts) · [Oracle test](../tests/features/chat/application/submission/submission-workflow.oracle.test.ts)

## subscriptions.convergence

Serialize subscription updates across activation and reset. Successful replies converge to current panel demand without extra RPCs.

**Authority:** Thread subscription interleavings and six two-panel handoffs in the merged subscription contract.

**Limits:** Two panels, two thread IDs, at most 60 generated events, upstream-only interest permits either attachment state.

**single resumable owner**

History

````text
[ { kind: 'interest', mode: 'resume', panel: 0, thread: 'b' } ]
````

Model prediction

````text
{ methods: [ [], [ 'thread/resume' ] ], required: [ false, true ] }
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

**Faults used for calibration**

- one owner causes two sequential resume requests
- resumable owner lost its subscription
- handoff lost the release between panel owners

[Law and model](../tests/app-server/connection/thread-subscriptions.model.ts) · [Oracle test](../tests/app-server/connection/thread-subscriptions.oracle.test.ts)

## threads.view-notification

A navigation failure can notify the owning open view only. Closing it suppresses a later failure.

**Authority:** Execution context and view ownership

**Limits:** Thread or new panel navigation with two failures and a close between.

**Case 1**

History

````text
'thread'
````

Model prediction

````text
[ { checkpoint: 'notices', value: [ 2, 0, [ 'Could not open panel' ] ] } ]
````

**Faults used for calibration**

- late view error displayed

[Law and model](../tests/features/threads/view/view.model.ts) · [Oracle test](../tests/features/threads/view/view.oracle.obsidian.test.ts)

## threads.visible-pagination

The catalog visits each cursor once, preserves the server order of visible interactive threads and reports cycles.

**Authority:** Thread listing contract

**Limits:** Two to eight sparse pages in active and archived inventories.

**empty intermediate page**

History

````text
{ archived: true, cycleIndex: 0, pages: [ [ 'interactive' ], [], [ 'subagent', 'interactive' ] ] }
````

Model prediction

````text
[ { checkpoint: 'request', value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', null ] },
  { checkpoint: 'request', value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', 'cursor-1' ] },
  { checkpoint: 'request', value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', 'cursor-2' ] },
  { checkpoint: 'result', value: [ [ 'thread-0-0', 'thread-2-1' ], 0 ] },
  { checkpoint: 'request', value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', null ] },
  { checkpoint: 'request', value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', 'cursor-1' ] },
  { checkpoint: 'request', value: [ 'thread/list', true, '/vault', 'recency_at', 'desc', 'cursor-2' ] },
  { checkpoint: 'result', value: [ 'cycle', 0 ] } ]
````

```mermaid
flowchart TD
    s0["request"] --> s1["request"] --> s2["request"] --> s3["result"] --> s4["request"] --> s5["request"] --> s6["request"] --> s7["result"]
```

**Faults used for calibration**

- sparse page terminates scan

[Law and model](../tests/app-server/services/thread-pagination.model.ts) · [Oracle test](../tests/app-server/services/thread-pagination.oracle.test.ts)

## title.editor-generation

Archiving retires only that row, and its late generation cannot replace a live editor.

**Authority:** Thread list editor ownership

**Limits:** Late generated success or rejection.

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

**Faults used for calibration**

- archived editor resurrected

[Law and model](../tests/features/threads/ui/thread-rename-editor.model.ts) · [Oracle test](../tests/features/threads/ui/thread-rename-editor.oracle.test.ts)

## title.generation-ownership

A manual rename or archival supersedes generated title work for that thread; unrelated threads keep their work.

**Authority:** docs/design.md — Which state wins

**Limits:** Two threads and one in-flight generation.

**Case 1**

History

````text
{ event: 'rename', id: 'thread' }
````

Model prediction

````text
[]
````

**Faults used for calibration**

- generated title overwrites a manual rename

[Law and model](../tests/features/threads/workflows/thread-auto-title-work.model.ts) · [Oracle test](../tests/features/threads/workflows/thread-auto-title-work.oracle.test.ts)

## title.persisted-context

Read full turns oldest first, stopping at the first usable dialogue, the end of history, or the five-page limit.

**Authority:** Title selection and pagination contract established in fd9ffaee7e03 and retained in PR #387.

**Limits:** One completed turn per page, with or without an answer.

**Y**

History

````text
[ true ]
````

Model prediction

````text
[ { checkpoint: 'read', value: [ 'thread/turns/list', 'thread', 'asc', 'full', null ] },
  { checkpoint: 'title context', value: { assistantResponse: 'Answer 0', userRequest: 'Request 0' } } ]
````

```mermaid
flowchart TD
    s0["read"] --> s1["title context"]
```

**Faults used for calibration**

- read past the first complete dialogue

[Law and model](../tests/features/threads/app-server/persisted-title-context.model.ts) · [Oracle test](../tests/features/threads/app-server/persisted-title-context.oracle.test.ts)

## title.restored-eligibility

Restoring a thread permits automatic naming only when it has no confirmed title.

**Authority:** Manual titles survive archival and restoration.

**Limits:** One thread, a confirmed name or cleared name, with naming requested before and after restoration.

**Case 1**

History

````text
'keep manual'
````

Model prediction

````text
[ { checkpoint: 'named', value: { generations: 0, writes: [] } },
  { checkpoint: 'archived', value: { generations: 0, writes: [] } },
  { checkpoint: 'restored', value: { generations: 0, writes: [] } } ]
````

```mermaid
flowchart TD
    s0["named"] --> s1["archived"] --> s2["restored"]
```

**Faults used for calibration**

- restoration overwrites a manual title

[Law and model](../tests/features/threads/workflows/restored-title.model.ts) · [Oracle test](../tests/features/threads/workflows/restored-title.oracle.test.ts)

## transport.stderr

Each complete stderr line is emitted once across byte boundaries. Stopping flushes a nonempty trailing line exactly once.

**Authority:** Stdio transport log delivery contract

**Limits:** Every byte split of two complete lines (one multibyte) and a partial trailing line.

**Case 1**

History

````text
0
````

Model prediction

````text
[ { checkpoint: 'running', value: [ true, [ [ '日本語' ], [ 'second line' ] ] ] },
  { checkpoint: 'stopped', value: [ false, [ [ '日本語' ], [ 'second line' ], [ 'partial' ] ], 1 ] } ]
````

```mermaid
flowchart TD
    s0["running"] --> s1["stopped"]
```

**Faults used for calibration**

- second complete line in one chunk is lost
- partial stderr delivered before stop

[Law and model](../tests/app-server/connection/transport.model.ts) · [Oracle test](../tests/app-server/connection/transport.oracle.test.ts)

## vault.write-lock

A pending write excludes its vault only. Success or failure releases the next writer.

**Authority:** Vault write lock public contract

**Limits:** Two vaults and two writes to the first; implicit and shared explicit keys.

**Case 1**

History

````text
{ fails: true, keyKind: 'explicit' }
````

Model prediction

````text
[ { checkpoint: 'independent', value: [ 'independent', [] ] },
  { checkpoint: 'settled', value: [ 'failed', 'next', [ 'next' ] ] } ]
````

```mermaid
flowchart TD
    s0["independent"] --> s1["settled"]
```

**Faults used for calibration**

- queued writer starts early

[Law and model](../tests/shared/vault/write-lock.model.ts) · [Oracle test](../tests/shared/vault/write-lock.oracle.test.ts)

## web.import-ownership

Only an import belonging to the current view can supply prepared input. Cancellation before response suppresses conversion.

**Authority:** Composer web import contract

**Limits:** Timely response or view invalidation before settlement.

**Case 2**

History

````text
false
````

Model prediction

````text
[ { checkpoint: 'completed', value: 'rejected' },
  { checkpoint: 'converted after retirement', value: false } ]
````

```mermaid
flowchart TD
    s0["completed"] --> s1["converted after retirement"]
```

**Faults used for calibration**

- retired view receives web context

[Law and model](../tests/features/chat/host/obsidian/web-context.model.ts) · [Oracle test](../tests/features/chat/host/obsidian/web-context.oracle.obsidian.test.ts)

## workspace.panel-lifetime

Workspace repair retains exactly one persistent owner. Focus is delivered only to the original panel after activation and reveal.

**Authority:** docs/design.md — independent working surfaces

**Limits:** All six orders of materialization and repair and all six orders of activation, reveal and replacement.

**Case 1**

History

````text
{ kind: 'repair', order: [ 'first', 'second', 'repair' ] }
````

Model prediction

````text
[ { checkpoint: 'owners', value: [ 'first' ] },
  { checkpoint: 'repair again', value: [ [ 'first' ], 1 ] } ]
````

```mermaid
flowchart TD
    s0["owners"] --> s1["repair again"]
```

**Faults used for calibration**

- second repair changes ownership

[Law and model](../tests/workspace/panel-coordinator.model.ts) · [Oracle test](../tests/workspace/panel-coordinator.oracle.obsidian.test.ts)

## workspace.persistent-owner

Duplicate repair selects only panels that share a persistent thread. Prefer an attached owner, then the active leaf among equally eligible owners, then the first eligible leaf.

**Authority:** docs/design.md — independent working surfaces and existing workspace repair contract.

**Limits:** Layout of up to 30 panels, three persistent threads.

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
[ 0, 2 ]
````

**Faults used for calibration**

- active detached leaf wins

[Law and model](../tests/workspace/panel-ownership.model.ts) · [Oracle test](../tests/workspace/panel-ownership.oracle.test.ts)
