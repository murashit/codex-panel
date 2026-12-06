# Release

[Check](../.github/workflows/check.yml) runs tagpr. The [publisher](../scripts/release/publish.mjs) attaches verified install assets and publishes the merged release PR body.

## Authorization

A release request authorizes preparation. Before merge, tagging or publication obtain approval for the exact notes, version, previous tag and proposed head/range. Leave auto-merge off. Reuse approval only while notes, version and included changes remain identical. Stop on uncertainty or mismatch. Recovery requires approval for both exact contents and recovery action. Preparation grants no authority to move tags or overwrite releases.

## Prepare the release PR and notes

Audit the entire previous-tag-to-head range against implementation, tests and callers. Select the highest-impact version independently of note headings.

| Bump | User impact |
| --- | --- |
| Patch | Workflow-preserving fixes, internals, routine CLI series updates |
| Minor | New capabilities, non-disruptive changes/removals, higher Obsidian floor |
| Major | Disrupted workflows, settings, stored data or support policy |

Review tagpr's version. Labels tagpr:minor and tagpr:major apply on the next main push. Wait and verify, or set the version on the PR branch with `npm version X.Y.Z --no-git-tag-version --ignore-scripts` and update manifest.json to match. For floor changes see [compatibility](development.md#obsidian). Preserve generated commit subjects until finalization so tagpr recognizes them.

### Write the public notes

Match the previous three [releases](https://github.com/murashit/codex-panel/releases). Group changes by what they mean for someone who uses Panel but hasn't seen the PR. Give that reader enough context to try a feature or recognize when a fix matters and what changes for them. A familiar UI label or a follow-up step can help.

Verify contributing Issue authors and thank them by handle.

| Heading | Content |
| --- | --- |
| Breaking Changes | Disrupted action or migration and how to adapt |
| Compatibility | Changed CLI series or Obsidian floor, old/new minimums and required update |
| Features & Changes | New or changed actions with limited disruption |
| Bug Fixes | Trigger and corrected outcome |

Keep support changes under Compatibility even for major releases. Leave internals to Full Changelog. Use `No user-facing changes.` for internal-only releases.

### Finalize the release PR

After generation settles, avoid concurrent main pushes or PR edits. Fetch main and PR head, inspect range and tree. Consolidate the release branch into one commit on current main with a direct version bump and subject `chore(release): X.Y.Z`. Replace the entire PR body with final public notes.

Run [release checks](development.md#validate-a-change) and commitlint. With the final commit checked out and origin/main fresh, pipe the exact proposed body to `node scripts/release/notes.mjs`. Push only the unmerged branch with a lease against the inspected remote head. On lease failure, main movement or regeneration, fetch and reverify tree, history, version, subject, notes and CI at the resulting head. Obtain [approval](#authorization).

## Make the publication decision

Immediately before merge, fetch the current body, head, base/main SHA, version files, history and required checks. Confirm approved notes byte-for-byte, approved version and range, single finalized commit and successful CI at its head. Repeat affected finalization on change. Use `gh pr merge --match-head-commit HEAD_SHA`; body edits are independent of that guard. Merge initiates publication.

## Verify the result or recover

Monitor the run. Compare merged body and published notes to approval. Verify main.js, manifest.json and styles.css. If interrupted, inspect run, exact tag, merged PR and current release/assets before retrying. Follow [recovery authorization](#authorization).

For an existing tag on main's history use `gh workflow run check.yml --ref main -f tag=X.Y.Z`. This uses main's publisher and builds the immutable tag. After a publisher fix, merge it before dispatching a new run. A job retry uses its original workflow. Preserve the tag. Recovery derives notes from the unique tagpr PR merged at that commit and validates the current format. If the tag, notes or assets differ from the approved release, pause recovery and confirm the intended contents with the release approver. Never edit metadata to bypass verification or rerun tagpr to recreate a tag.

## Verify Community publication

Using the owner's signed-in [dashboard](https://community.obsidian.md/account/plugins/codex-panel), check existing submissions before submitting. If needed use **Check for new releases** ([FAQ](https://docs.obsidian.md/community-directory/faq)). Community publication is verified when Current release shows the target version, review is Completed and build match is Pass. GitHub publication can succeed while Community review is pending.

## Automated PR authentication

For CLI update PRs and tagpr, install the dedicated GitHub App only on this repository with Contents and Pull requests write, Issues read and no branch-protection bypass. Set both Actions secrets `CODEX_PANEL_APP_CLIENT_ID` and `CODEX_PANEL_APP_PRIVATE_KEY`. Verify automatic checks on the next tagpr PR and by dispatching the CLI update on main when a newer series is available.

Without App secrets, tagpr uses `GITHUB_TOKEN`. Enable **Allow GitHub Actions to create and approve pull requests** in Settings → Actions → General. Checks may need approval. Release publication uses `GITHUB_TOKEN`.
