# Codex Panel

Before adding state or coordination, check which owner already has the information and which guarantees Codex or Obsidian already provides.

## What To Read

Read the guidance for your task before starting. Ordinary changes need no separate workflow skill.

| Task | Guidance |
| --- | --- |
| Supported behavior and requirements | [README](README.md) |
| Product, state, and UI responsibility boundaries | [Design](docs/design.md) |
| Implementation, tests, validation, commits and PRs | [Development](docs/development.md) |
| Designing or reviewing an oracle | [Oracle Design skill](.agents/skills/codex-panel-oracle-design/SKILL.md) |
| Live Obsidian validation | [Obsidian Dev skill](.agents/skills/codex-panel-obsidian-dev/SKILL.md) |
| CLI baseline and generated bindings | [CLI update procedure](docs/development.md#codex-app-server) |
| Repository-wide architecture review | [Design Review skill](.agents/skills/codex-panel-design-review/SKILL.md) |
| Release preparation, publication, recovery | [Release](docs/release.md#authorization) |

For each CLI update, identify improvements the new version enables in existing Panel workflows. Compare them with current behavior and weigh user benefit against maintenance cost. Report worthwhile proposals separately, or say none qualified. Implement them only on request.

When handing off a release, identify the prepared candidate or published version, verification evidence and outstanding approval or recovery work. Distinguish GitHub publication from pending Community review.

## Oracle changes

Before writing an oracle for a new law, get maintainer approval for the guarantee, its rationale, and one representative history with its expected outcome. If the maintainer already approved these in the request, proceed with that approval.

Before changing or deleting an existing oracle, report the proposal to the maintainer and wait for approval. Name the law, say exactly what you would change, and explain why. If the guarantee changes, give one concrete history and the expected result before and after. If you would weaken or remove a check, identify what it currently catches and how that behavior will be covered. For a refactor that preserves the guarantee, explain the change to the model or test and its purpose.

## Review and Completion

For material complexity, ownership, dependency, state or async lifetime choices, involve an independent read-only contributor before deciding. Have them derive the simplest complete model from requirements and existing guarantees before seeing proposals. A fresh read-only subagent outside design and implementation reviews final behavior, contracts, regressions and [simplifications](docs/development.md#review-and-simplify-a-change).

Substantive guidance changes need fresh read-only review for necessity, scope, accuracy and usability. For repository-wide assessments, have a fresh read-only contributor challenge material findings. If unavailable or disproportionate, record why and make a separate second pass. Other changes need a second pass proportional to impact.

Give reviewers goals, constraints, sources, base and validation before conclusions. Follow evidence beyond the diff. Renew affected reviews after material edits and seek fresh judgment when assumptions shift or a reviewer is invested. Repeat affected [validation](docs/development.md#validate-a-change) on final content and history.

## Maintaining Guidance

Read related guidance. Keep shared procedures in README or docs/ and link to them from agent skills. Give each rule one owner and a concrete reader need. Keep rationale and work logs in discussion.
