# Deploying plugins to the BB marketplace

Plugins are listed at https://getbb.app/marketplace from this public repository, `shapeless-space/bb-plugins`. There is no review or pull request: a crawler reads each plugin's listing from its newest release tag. Pushing `master` alone does not update a listing.

Pushing a tag publishes to everyone. Agents: show the user the account, commit, version, tag and commands, and get approval before any push.

## Release a new version

1. Raise `version` in `<name>/package.json`, then run `./install-plugins.sh <name>` to update the lockfile, build and reload.
2. In `<name>/`, run the checks and fix every error:

   ```sh
   npm run typecheck
   npm test
   bb plugin publish --check --source github
   ```

   The check never publishes. A `no-release-tag` warning is expected for a plugin's first release.
3. Commit, then push the commit and an annotated tag:

   ```sh
   git push origin master
   git tag -a <name>/vX.Y.Z -m "<name> X.Y.Z"
   git push origin <name>/vX.Y.Z
   ```

   The tag must match `version` and include the directory and the `v`. Never move or reuse a pushed tag; release a new version instead.
4. Confirm the listing:

   ```sh
   curl -s https://getbb.app/marketplace/index/v1/report.json |
     jq '{generatedAt, result: .sources["github:shapeless-space/bb-plugins/<name>"]}'
   ```

   - `listed` with the new version: live at `https://getbb.app/marketplace/<name>`.
   - `skipped`: fix the `reason`, then release a new version.
   - Missing, or still the old version: compare `generatedAt` with the time you pushed. If it is older, the crawler has not run yet. It usually takes about 30 minutes, but has taken 3 hours. Do not re-release to hurry it.

## Listing content

Everything comes from the tagged release:

| Listing | Source in `<name>/` |
| --- | --- |
| Description | `bb.description` in `package.json`: under 140 characters, starts with a verb |
| Tags | `keywords` |
| Category, screenshots | `bbMarketplace` |
| Overview | `PLUGIN_OVERVIEW.md`: at most 4000 characters, no images, tables or HTML; state any cost |

Screenshots go in `<name>/screenshots/`: real UI, PNG, JPEG or WebP, at least 1200 px wide, at most 2 MiB. Look at each one for private project names, paths and thread text before committing.

## Add a new plugin

Follow "When adding a new plugin" in [AGENTS.md](../AGENTS.md); the crawler finds plugins through `.bb/plugins.json`. Name the package `bb-plugin-<name>`, include `bb-plugin` in `keywords`, set `license` and `repository` as the existing plugins do, and fill in the listing content above. Then release it as described here.

## Before pushing

- Commit with the GitHub noreply address, not a personal email. It is set per clone, so check `git config user.email` in a fresh one.
- In a sandboxed agent shell, `gh` can fail with a certificate error that looks like a sign-out, and the check can report `offline`. Rerun outside the sandbox before changing any login.
