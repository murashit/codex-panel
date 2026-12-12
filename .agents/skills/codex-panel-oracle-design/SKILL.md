---
name: codex-panel-oracle-design
description: Design or review a Codex Panel oracle around a user-visible or protocol guarantee.
---

# Oracle design

A useful law lets a maintainer predict the outcome of a short history and recognize a false alarm. Follow the [maintainer approval boundary](../../../AGENTS.md#oracle-changes). After npm ci, read the relevant installed skill in `node_modules/@tanstack/oracles/skills/<name>/SKILL.md`. Use `oracles-explore` to find potential laws, `oracles-design` to implement them, `oracles-review` to challenge them, `oracles-evaluate-review` to verify findings, and `oracles-setup` when changing the integration. See [Development](../../../docs/development.md#stateful-behavior-and-oracles) for a working example, replay and mutation review.

Start with the outcome of a user workflow or a contract another component relies on. Use one law when different histories change the expected result. A single UI interaction with one expected outcome can usually stay an ordinary test. Use the desktop smoke when Obsidian itself decides the result, such as focus or layout.

**Find the decision.** Two panels hand off a thread. If the resume reply arrives while neither panel wants it, release the subscription and resume when the second panel claims it. If the second panel already claimed it, the same reply satisfies both requests. The expected RPCs follow from who wants the thread when the reply arrives.

**Observe what matters.** A reader who scrolls up should stay in place when a response grows. The final scroll position can establish that promise across different browser APIs. For an async command, an intermediate checkpoint can matter just as much: a stale history reply must leave the live answer visible even if a later refresh would restore it.

**Try both sides of the boundary.** Updating one command must preserve the output of the others. Taking a copy before the update exposes an in-place mutation that a reference comparison can miss. Conversely, an absent attachment list and an empty one can render identically. Would the checker accept both?

**Keep the model independent and small.** When the inputs determine the next operation, the production state machine can express that decision directly. A test can still predict the resulting RPCs from the panel actions. When several owners cooperate, a short expected conversation or sequence of writes can cover the whole interaction without recreating each owner's states.
