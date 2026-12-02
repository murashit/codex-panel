# Codex Panel

Before adding state or coordination, check which owner already has the information and which guarantees Codex or Obsidian already provides.

## What To Read

Read the guidance for your task before starting. Ordinary changes need no separate workflow skill.

| Task | Guidance |
| --- | --- |
| Supported behavior and requirements | [README](README.md) |
| Product, state, and UI responsibility boundaries | [Design](docs/design.md) |
| Implementation, tests, validation, commits and PRs | [Development](docs/development.md) |
| Live Obsidian validation | [Obsidian Dev skill](.agents/skills/codex-panel-obsidian-dev/SKILL.md) |
| CLI baseline and generated bindings | [App-Server Update skill](.agents/skills/codex-panel-app-server-update/SKILL.md) |
| Repository-wide architecture review | [Design Review skill](.agents/skills/codex-panel-design-review/SKILL.md) |
| Release preparation, publication, recovery | [Release skill](.agents/skills/codex-panel-release/SKILL.md) for entry, [Release](docs/release.md) for policy |
| CI diagnosis, scheduled workflows, GitHub App setup | [Automation](docs/automation.md) |

## Review and Completion

- **Design and implementation.** When a choice materially affects complexity, responsibilities, dependency boundaries, shared state, or asynchronous lifetimes, involve an independent read-only contributor before settling the design. Ask them to derive the simplest complete ownership model from requirements and existing guarantees before evaluating a proposal. For final review, a fresh read-only subagent outside the design and implementation checks behavior, contracts, regressions, and [opportunities to remove or consolidate related code, tests, and fixtures](docs/development.md#review-and-simplify-a-change).
- **Guidance and policy.** Substantive changes need a fresh read-only reviewer to assess necessity, scope, accuracy, and usability.
- **Repository-wide review-only assessments.** Have a fresh read-only contributor challenge material findings. If that is unavailable or disproportionate, record why and make a separate second pass.
- **Other changes.** A direct second pass suffices. Trivial changes need no formal alternatives or extra reviewers.

Give reviewers the requested outcome, constraints, relevant sources and contracts, comparison base, and validation evidence before sharing a preferred conclusion or prior verdict. They may follow related paths beyond the diff. Resolve findings against evidence. Reopen affected reviews when edits or implementation evidence could change the judgment. Seek a fresh perspective when assumptions or design change materially or a reviewer is too invested in an earlier choice.

[Validate the final change](docs/development.md#validate-a-change). Repeat affected checks after edits or history reorganization.

## Maintaining Guidance

Change guidance for a concrete reader need or inaccurate information. Read related guidance first, keep each rule with one owner, and make required actions and conditions easy to find. Keep editing rationale and work logs in the discussion.
