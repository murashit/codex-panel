---
name: codex-panel-design-review
description: Review Codex Panel architecture repository-wide when explicitly requested. Excludes review of an individual change.
---

# Codex Panel Design Review

1. Inventory authored flows, tests and fixtures separately from generated artifacts. Trace each flow from trigger to outcome across lifecycle, protocol, UI and persistence. Include build and source policies.
2. Compare ownership with [Design](../../../docs/design.md). Follow copied state and handoffs through refresh, failure and concurrency. Run `npm run review:duplication:all`.
3. Weigh each change against keeping the current design. Rank findings by requested focus, impact and dependencies. Cite locations, costs, benefits and uncertainty. Explain material rejections and gaps, even when no findings remain. Implement only on request.
