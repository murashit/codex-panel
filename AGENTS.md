# Codex Panel

## What to read

Read the guidance for your task before starting.

| Task | Guidance |
| --- | --- |
| Product overview, setup and requirements | [README](README.md) |
| State, UI and ownership decisions | [Design](docs/design.md) |
| Implementation, validation and PRs | [Development](docs/development.md) |
| CLI updates and generated bindings | [Codex App-Server](docs/development.md#codex-app-server) |
| Release preparation, publication or recovery | [Release](docs/release.md#authorization) |
| Oracle design or review | [Oracle Design](.agents/skills/codex-panel-oracle-design/SKILL.md) |
| Live Obsidian validation | [Obsidian Dev](.agents/skills/codex-panel-obsidian-dev/SKILL.md) |
| Repository-wide architecture review | [Design Review](.agents/skills/codex-panel-design-review/SKILL.md) |

## Oracle changes

Obtain maintainer approval before writing a new law. Include its guarantee, rationale and one history with the expected outcome. Approval in the request counts.

Strengthen enforcement of adopted laws directly. Changing a guarantee, domain, observation point, allowed outcome or limit requires approval with a history showing both outcomes. For removal, seek approval with the affected behavior and remaining coverage.

## Review and completion

Before presenting a plan, independently derive the simplest design that satisfies the requirements. Challenge the proposed design against it, including tests and supporting code. Repeat this comparison against the implemented result before handoff.

At handoff, use fresh, independent read-only review for these changes.

- Implementation — check contracts, regressions and [simplifications](docs/development.md#review-and-simplify-a-change) with someone outside design and implementation.
- Substantive guidance — check necessity, scope, accuracy and usability.
- Repository-wide assessments — challenge material findings.

Share the goal, constraints, sources, base and validation evidence before conclusions. Follow evidence beyond the diff. Repeat review after material edits. Change reviewers when assumptions shift or independence is in doubt.

For other work, make a proportional second pass. If independent review is unavailable or disproportionate, explain why and make a separate second pass.

## Maintaining guidance

Before editing documentation, identify its intended reader, their task or decision, and what the current text leaves unanswered or gets wrong. Leave the document unchanged if it already meets that need.

Match the document's purpose, tone and level of detail. Read related guidance, integrate overlapping material and keep each rule in one place. Review the resulting section as a whole.

Keep shared procedures in README or docs/. Link from skills only where needed. Leave editing rationale and work logs in discussion.
