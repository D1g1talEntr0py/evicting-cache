# Release Process

## Overview

Releases run automatically on pushes to `main` using [git-cliff](https://git-cliff.org/) 2.10.1 and [Conventional Commits](https://www.conventionalcommits.org/). Do not manually bump the package version. Release tooling is installed only in CI, not in `package.json`.

## Commit Messages

Use `type(optional-scope): description`. Release eligibility is checked separately from changelog inclusion:

| Commit | Release |
|---|---|
| `feat: add a method` or `feat(cache): add a method` | Minor |
| `fix`, `perf`, or `revert`, with or without a scope | Patch |
| Any conventional type with `!`, such as `refactor(cache)!: change API` | Major |
| Any conventional commit with a `BREAKING CHANGE:` or `BREAKING-CHANGE:` footer | Major |
| `docs`, `style`, `chore`, `refactor`, `test`, `build`, `ci`, or other types without breaking changes | No independent release |
| Non-conventional commits, including merge commits | No independent release |

Breaking changes **must** be marked with `!` after the type/scope (for example `feat!:` or `feat(cache)!:`) or with a `BREAKING CHANGE:` footer. Only then does git-cliff bump the major version (`breaking_always_bump_major = true` in `cliff.toml`); a plain `feat:` for an incompatible change would publish it as a minor release. For example:

```text
refactor(cache)!: change capacity semantics

BREAKING CHANGE: Capacity can no longer be changed after construction.
```

The local `commit-msg` hook in `.githooks/` enforces this format on the first line of each commit message. `pnpm install` enables it through the `prepare` script (`git config core.hooksPath .githooks`). Subjects that Git generates (`Merge ...`, `Revert "..."`, `fixup! ...`, `squash! ...`, `amend! ...`) are also accepted.

Every commit appears in the changelog, including non-conventional commits and release automation commits. Non-release commits wait for the next release, when the **full** changelog is regenerated from Git history. Unknown types and non-conventional commits appear under Other Changes. Existing historical prose is left untouched during this migration; the next release replaces it with generated history.

## Contributor Workflow

1. Create a feature branch and make changes.
2. Use conventional messages for commits. For squash merges, edit the squash message to reflect the intended release type; for merge commits, the individual commits are also analyzed.
3. Open a pull request targeting `main`. CI (`.github/workflows/ci.yml`) runs lint (source, tests, scripts, and config files), type checking (`tsconfig.json` and `tsconfig.test.json`), coverage tests, and the project's TypeScript/terser build on Node.js 22, 24, and 26, then uploads coverage to Codecov.
4. Merge after checks pass. Only eligible commits since the latest reachable stable `vX.Y.Z` release tag trigger publishing.

## Automated Release

The release workflow (`.github/workflows/publish.yml`) runs on every push to `main` and serializes releases without cancelling an in-progress publish. Every job is granted only the permissions it needs (the workflow default is none), and only the job that pushes keeps Git credentials. It runs these jobs in order:

1. **CI** (`contents: read`): calls `ci.yml` as a reusable workflow, so nothing is released unless lint, type checking, 100% coverage tests, and the build pass on Node.js 22, 24, and 26 for the exact pushed commit. The Codecov upload is skipped in this call so releases never depend on Codecov availability. (`ci.yml` still runs on its own for pushes to `main` to keep the CI badge and Codecov's default-branch coverage current.)
2. **Prepare release** (`contents: read`, no OIDC token, Node.js LTS):
   1. Fetches full history and tags, installs pinned git-cliff, and verifies the release policy with unit tests and disposable Git fixtures.
   2. Checks release eligibility before calling `git-cliff --bumped-version`. Empty output, an unchanged version, or `There is nothing to bump` skips every later job; other errors fail the run.
   3. Generates separate release notes with `--unreleased --strip header` and regenerates the full changelog. Every git-cliff call uses `--github-repo "$GITHUB_REPOSITORY"` for repository-aware links.
   4. Removes the `v` prefix and updates `package.json` using `npm version --no-git-tag-version --ignore-scripts`.
   5. Installs dependencies from the frozen lockfile without a dependency cache, runs `pnpm audit` and `pnpm build`, packs `evicting-cache`, verifies its JavaScript, declarations, and changelog, and smoke-tests the packed ESM cache.
   6. Uploads the tarball, release notes, `CHANGELOG.md`, and `package.json` as the `release` workflow artifact.
3. **Commit and tag release** (`contents: write`): checks out the same commit, applies the generated `CHANGELOG.md` and `package.json`, commits them as `chore(release): X.Y.Z [skip ci]`, creates `vX.Y.Z`, and atomically pushes the commit and tag to `main`.
4. **Publish to npm** (`id-token: write`, `npm` environment): downloads the exact packed tarball, installs a pinned npm CLI (trusted publishing needs npm 11.5.1 or later), and publishes it with provenance through OIDC trusted publishing. This job does not check out the repository or install dependencies, and no npm token is required.
5. **Create GitHub release** (`contents: write`): creates the GitHub release for `vX.Y.Z` with the separate release notes and the exact published tarball.

The tag is pushed *before* publishing because publishing is the only irreversible step. If the push is rejected (for example, because `main` moved or branch rules block the bot), the run stops and nothing is published; the next push releases the pending commits. If publishing fails after the tag is pushed, use **Re-run failed jobs**: it republishes the same artifact without rebuilding or re-tagging.

The configuration forces minor and major bumps for features and breaking changes even before 1.0.0. With no existing release tags, git-cliff starts at `v0.1.0`.

## Local Validation And Preview

Install git-cliff 2.10.1 locally and fetch full history and tags before previewing. These commands do not change the package version, create tags, or publish:

```sh
export GITHUB_REPOSITORY=D1g1talEntr0py/evicting-cache
node --test .github/scripts/release-version.check.js
node .github/scripts/release-version.js
git-cliff --github-repo "$GITHUB_REPOSITORY" --unreleased --strip header
git-cliff --github-repo "$GITHUB_REPOSITORY" --output /tmp/evicting-cache-changelog.md
pnpm audit
pnpm lint
pnpm type-check
pnpm test:coverage
pnpm build
```

The helper prints an unprefixed version only when a release is needed. Fixture tests are skipped if git-cliff is not installed; they always run in the release workflow. Direct git-cliff previews do not enforce release eligibility, so use the helper to decide whether publishing is appropriate.

## Verification And Troubleshooting

- Check [Actions](https://github.com/D1g1talEntr0py/evicting-cache/actions), [npm](https://www.npmjs.com/package/evicting-cache), and [GitHub releases](https://github.com/D1g1talEntr0py/evicting-cache/releases).
- If no release is created, check for eligible commits since the last stable release tag. `refactor` alone does not trigger a release.
- If the bump is unexpected, check for `feat`, `!`, and breaking-change footers. Breaking changes take priority over features and patches.
- If no release runs at all, check the **CI** job of the Release workflow: release jobs only run after it passes.
- If publishing fails, verify the `npm` GitHub environment and npm trusted publisher configuration for this repository and `publish.yml`. Only the **Publish to npm** job is granted `id-token: write`; it uses the pinned npm CLI. After fixing the cause, use **Re-run failed jobs** so the already-tagged tarball is published (the `release` artifact must not have expired).
- If the **Commit and tag release** push fails, nothing was published. Branch rules must permit the workflow bot to push release commits and tags to `main`.
- If publishing succeeds but the GitHub release fails, re-run the failed job. Do not blindly republish an existing npm version; reconcile npm, the tag, and the GitHub release first.
- GitHub Actions are pinned to full commit SHAs; Dependabot (`.github/dependabot.yml`) proposes weekly updates for them.
