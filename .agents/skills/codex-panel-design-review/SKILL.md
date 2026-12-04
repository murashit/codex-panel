---
name: codex-panel-design-review
description: Review Codex Panel architecture repository-wide when explicitly requested. Excludes review of an individual change.
---

# Codex Panel Design Review

Inventory authored product flows, tests and fixtures separately from generated artifacts. Trace triggers to outcomes across lifecycle, protocol, UI, persistence, build and source policies. Derive required owners and decisions from [Design](../../../docs/design.md). Compare call paths, dependency direction, copied state and handoffs under refresh, failure and concurrency. Track coverage and gaps.

Run `npm run review:duplication:all`. Apply the [review criteria](../../../docs/development.md#review-and-simplify-a-change) and [independent review](../../../AGENTS.md#review-and-completion). Weigh each candidate against keeping the current design. Rank findings by requested focus, impact and dependency order. Cite locations, cost, proposed change, benefit and uncertainty. Explain material rejections and blocked questions. Reopen for new evidence. Report consequential gaps even if there are no findings. Implement only if requested.
