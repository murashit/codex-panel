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

For an adopted law, strengthen its enforcement directly. Get maintainer approval before changing its guarantee, domain, observation points, allowed outcomes or limits, or deleting the law. Show a concrete history and its old and proposed outcomes. For a removal, identify the user behavior affected and its remaining coverage.

## Review and Completion

Before implementation, seek independent read-only advice if the requirements and existing contracts leave a material design choice open. Name the decision and let the reviewer work from the constraints before sharing proposals.

At handoff, use a fresh independent read-only reviewer for the following work:

| Work | Review focus |
| --- | --- |
| Implementation | Behavior, contracts, regressions and [simplifications](docs/development.md#review-and-simplify-a-change). Choose someone outside design and implementation. |
| Substantive guidance | Necessity, scope, accuracy and usability. |
| Repository-wide assessment | Challenge material findings. |

For other work, make a second pass proportional to impact. If independent review is unavailable or disproportionate, record why and make a separate second pass.

Give reviewers the goal, constraints, sources, base and validation evidence before conclusions. Follow evidence beyond the diff. After material edits, review the affected work again. Seek fresh judgment when assumptions shift or a reviewer is invested.

## Maintaining Guidance

Read related guidance. Keep shared procedures in README or docs/ and link to them from agent skills. Give each rule one owner and a concrete reader need. Keep rationale and work logs in discussion.
