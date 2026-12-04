# Automation

## Diagnose a CI Failure

Replay shuffled single-worker Vitest failures with `npm run test:order -- --sequence.seed <reported-seed>`. On POSIX, `CI=1 npm run check` reproduces the full CI check mode. Use this for order dependence or shared runner changes.

## Mutation Runs

Dispatch the [workflow](../.github/workflows/mutation.yml) with `gh workflow run mutation.yml`. Add `-f force=true` after shared setup, dependency or environment changes that Stryker cannot infer from test and mutant ranges. On Linux with GNU timeout, use `node scripts/mutation/run.mjs [--force]` locally. For focused diagnostics run `npm run test:mutation -- <options>`.

```sh
gh run list --workflow mutation.yml --limit 5
gh run download RUN_ID --pattern 'mutation-*' --dir /tmp/mutation-RUN_ID
```

Before interpreting mutation.html or mutation.json, verify the execution outcome and run.json's commit and completed fields. Interrupted runs can retain partial logs and checkpoints. Restore, cleanup and expiry rules live in the workflow.

## Codex CLI Update Automation

The scheduled workflow proposes the latest stable patch of a newer CLI series. Dispatch on main to retry acquisition or generation. If branch creation succeeded but PR creation failed, inspect the branch and create its PR manually or remove it before retrying. Review runtime compatibility using the [CLI update procedure](development.md#codex-app-server).

## GitHub App Setup

Install the dedicated App only on this repository with Contents and Pull requests write and Issues read, without branch-protection bypass. Set Actions secrets CODEX_PANEL_APP_CLIENT_ID and CODEX_PANEL_APP_PRIVATE_KEY together. Verify update PR creation and automatic checks by dispatching on main when a newer series exists.

Verify checks on the next tagpr PR too. Without App secrets, tagpr uses GITHUB_TOKEN and requires **Allow GitHub Actions to create and approve pull requests** in Settings → Actions → General. Checks may require approval. Publishing uses GITHUB_TOKEN.
