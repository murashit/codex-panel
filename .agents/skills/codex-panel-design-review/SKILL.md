---
name: codex-panel-design-review
description: Review Codex Panel architecture repository-wide when explicitly requested. Excludes review of an individual change.
---

# Codex Panel Design Review

Use [Design](../../../docs/design.md), the [review and test criteria](../../../docs/development.md#review-and-simplify-a-change), and [AGENTS.md](../../../AGENTS.md#review-and-completion). Implement findings only when the task includes changes.

## Establish coverage

Inventory authored product and test surfaces separately from generated code and artifacts. Trace principal flows through lifecycle, app-server adaptation, UI, persistence, build/generation, and source-policy checks. Assess tests and fixtures as design subjects as well as evidence.

For each principal flow, start with its normal trigger and promised result. Derive the state, decisions, and owners it needs, then compare them with the actual call path. Look for duplicated decisions, copied state, unnecessary handoffs, and responsibilities already covered by a dependency. Trace refresh, failure, and concurrent use to establish which guarantees each boundary preserves. Across the assessment, examine dependency direction, state and data ownership, normal-path complexity, lifecycle and recovery, and test contracts. Keep a concise ledger of reviewed flows and gaps.

Run `npm run review:duplication:all` and interpret the [duplication report](../../../docs/development.md#investigate-duplication). Establish each candidate's concrete benefit and strongest keep-current case before developing a replacement.

## Evaluate and report

Apply AGENTS.md's independent-review requirements to material candidates and architecture judgments.

Use the requested focus to weight findings within this repository-wide assessment. Rank accepted findings by their impact on users or maintenance and by dependency order, with exact sources, current cost, proposed change, impact, and uncertainty. Explain important rejected candidates and blocked questions; reopen rejected candidates only for material new evidence. Report coverage and gaps. A no-finding result is valid, but unresolved consequential questions preclude an unqualified pass.
