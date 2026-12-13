# Release

## Authorization

A release request authorizes preparation only. Leave auto-merge off. Before merge, tagging or publication, obtain approval for the exact notes, version, previous tag and proposed head or range. Reuse approval only while the notes, version and included changes remain identical. Stop on uncertainty or mismatch. Recovery requires approval of both contents and action. Preparation never authorizes moving tags or overwriting releases.

## Prepare the candidate

Audit the full range since the previous tag against callers and tests. Choose the highest impact independently of note headings.

| Impact | Bump |
| --- | --- |
| Disrupted workflows, settings, stored data or support policy | Major |
| New capabilities, non-disruptive changes or removals, higher Obsidian floor | Minor |
| Workflow-preserving fixes, internals, routine CLI series updates | Patch |

Keep generated commit subjects until tagpr settles. Labels `tagpr:minor` and `tagpr:major` apply on the next main push. To correct the version immediately, run `npm version X.Y.Z --no-git-tag-version --ignore-scripts` on the PR branch and match `manifest.json`.

### Write the public notes

Replace the entire PR body. Match the last three [releases](https://github.com/murashit/codex-panel/releases). Describe how to try a feature, recognize a fixed problem or migrate a disrupted workflow. Put support changes under Compatibility even for major releases. Give old and new minimums and the required update. Verify and thank contributing issue authors by handle.

Leave internals to Full Changelog. For internal-only releases use `No user-facing changes.`

## Finalize and merge

1. Avoid concurrent pushes and edits. Fetch main and the PR head. Inspect the range and tree. Consolidate the bump into one `chore(release): X.Y.Z` commit directly on current main.
2. Run all [code and metadata checks](development.md#validate-a-change) and commitlint. With that commit checked out and `origin/main` fresh, pipe the exact PR body to `node scripts/release/notes.mjs`. Push only the unmerged branch with a lease against the inspected head.
3. Obtain [approval](#authorization). Immediately before merge, verify the live body byte-for-byte, version files, range, base, single commit and successful CI at the approved head. On lease failure, regeneration or other changes, fetch again and repeat affected checks.
4. Merge with `gh pr merge --match-head-commit HEAD_SHA`. This starts publication. The head guard cannot detect body edits.

## Verify publication

| Destination | Evidence |
| --- | --- |
| GitHub | Monitor the run. Compare merged and published notes with approval. Verify the install assets. |
| [Community dashboard](https://community.obsidian.md/account/plugins/codex-panel) | Check existing submissions before using [Check for new releases](https://docs.obsidian.md/community-directory/faq). Confirm the target Current release, Completed review and Pass build match. |

Report the candidate or published version, evidence and outstanding approvals or recovery. Distinguish GitHub publication from pending Community review.

## Recover an interrupted release

Inspect the run, tag, merged PR, release and assets. Resolve discrepancies with the approver before [authorized recovery](#authorization). Preserve the tag. Never bypass verification by editing metadata or rerunning tagpr.

For an existing tag on main's history, use `gh workflow run check.yml --ref main -f tag=X.Y.Z`. Merge publisher fixes before dispatching. A job retry uses the original workflow.

## Automated PR authentication

Install the dedicated GitHub App only here with Contents and Pull requests write, Issues read and no branch-protection bypass. Set Actions secrets `CODEX_PANEL_APP_CLIENT_ID` and `CODEX_PANEL_APP_PRIVATE_KEY`. Verify automatic checks on the next tagpr PR and dispatch the CLI update on main when a newer series is available.

Without App secrets, enable **Allow GitHub Actions to create and approve pull requests** in Settings → Actions → General for tagpr. Checks may need approval.
