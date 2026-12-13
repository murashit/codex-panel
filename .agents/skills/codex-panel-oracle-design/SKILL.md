---
name: codex-panel-oracle-design
description: Design or review a Codex Panel oracle around a user-visible or protocol guarantee.
---

# Oracle design

Check [approval](../../../AGENTS.md#oracle-changes) and [when to use a model](../../../docs/development.md#stateful-behavior-and-oracles). Use desktop smoke for outcomes Obsidian controls, such as focus or layout.

After `npm ci`, read `node_modules/@tanstack/oracles/skills/<name>/SKILL.md` for the task. Use `oracles-explore` to find laws, `oracles-design` to implement them, `oracles-review` to challenge them, `oracles-evaluate-review` to verify findings or `oracles-setup` for integration.

- **What changes the result?** During a thread handoff, release the subscription if neither panel wants it when resume completes. If the second panel already claimed it, the same reply serves both. Predict the RPCs from panel actions without rebuilding each owner's state machine.
- **When must it hold?** Check the reader's scroll position after a response grows. Check a stale history reply immediately, before another refresh can hide a lost live answer.
- **What should pass or fail?** Snapshot other commands' output before an update to detect in-place mutation. Allow equivalent representations, such as absent and empty attachment lists when they render identically.
