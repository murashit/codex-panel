# Design

Codex Panel is the Obsidian interaction surface for Codex, not an independent runtime or general-purpose productivity suite.

This document records durable design direction and responsibility boundaries. `README.md` introduces the product, its requirements, setup, and essential usage. `docs/development.md` explains how to develop, validate, and maintain the project. Keep implementation details and change history out of these documents unless they are necessary for the document's purpose.

## Product Boundary

Keep the Panel thin. It owns interaction and presentation in Obsidian; `codex app-server` owns runtime behavior and thread semantics.

The panel may provide a narrow management surface for Codex-owned state when direct configuration is impractical, provided app-server retains the semantics. Panel settings should contain only Panel-owned preferences.

User-supplied context and bounded, read-only Obsidian tool results are untrusted prompt input. They confer no authority, do not become Panel-owned thread metadata, and leave resource access governed by Codex permissions.

## Sources of Truth

`codex app-server` is the source of truth for Codex state. Each cached resource has one Panel owner; transient failures and partial reads must not replace a more authoritative view.

Successful Panel actions should appear coherently across affected surfaces. Changes from independent clients may converge eventually; do not impose global ordering unless a user-visible invariant requires it.

Because app-server is experimental, favor a clean current flow over speculative compatibility layers.

The Codex executable and Vault root define an app-server context, with the Vault root as its workspace and working directory. Retired contexts must not change active UI or shared state.

## Code Boundaries

Translate app-server payloads at the boundary into Panel-owned concepts suitable for user interaction. Keep protocol decisions and response shapes inside adapters.

Share domain vocabulary only when multiple boundaries genuinely use the same contract.

## State transitions

Use XState for Panel-owned workflows whose current phase determines which events can start, cancel, or complete an operation. Give each independent lifetime one owner. The selection rewrite actor owns generation until preview, failure, or dismissal. Thread editors have separate actors because editing and saving different rows can overlap. A connection owns its thread subscriptions across panel lifetimes.

Read availability and progress from the owning snapshot. Keep Codex notifications, TanStack Query results, and Obsidian attachment handles with their existing owners. Derive their display state where it is used.

## UI Ownership

Keep declarative UI composition under one owner and imperative Obsidian integration at the boundary.

Each chat panel owns an XState session actor. An active thread owns the turn states for idle, optimistic start, and running. Leaving that thread exits its turn state. The session snapshot determines which turn transitions the panel can accept, whether a fork draft can be cancelled, and whether an open panel has work that prevents reuse. Commands and UI selectors read the same snapshot. Views subscribe to the values they display.

Thread-state restrictions must remain consistent wherever an action is offered and be defined in one place.

## Interaction Principles

Each panel is an independent Codex working surface. A persistent thread has at most one panel owner, while different threads remain independent.

Asynchronous work may publish local results only while its owner still targets them. Committed shared facts and required cleanup must not depend on the initiating view remaining open.

Runtime controls should express visible intent for the active thread rather than copy Codex configuration. Diagnostics should expose only actionable troubleshooting facts.

Prefer interface structure and state over explanatory copy. Normalize absent or unknown protocol values before display rather than exposing transport details.

Server requests should become Panel UI only when the user can naturally answer them in context; unsupported requests remain diagnostic.

Thread streams should separate conversation from diagnostics and preserve item identity across history and streaming updates.

Follow Obsidian's interaction and visual conventions; reserve custom treatment for Codex-specific states.
