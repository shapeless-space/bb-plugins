# bb-plugins

Multi-plugin repository for BB. Each plugin lives in its own top-level directory with its own `package.json`.

## Plugin registry (`plugins.yaml`)

`plugins.yaml` is the single source of truth for plugins in this repository. `./install-plugins.sh` reads `plugins.yaml`, regenerates `.bb/plugins.json`, and installs or rebuilds and reloads every listed plugin in BB.

When adding a new plugin:

1. Create the plugin in its own top-level subdirectory (`./<name>/`).
2. Add its `name` and `path` entry to `plugins.yaml`.
3. Run `./install-plugins.sh` (or `./install-plugins.sh <name>`) so `.bb/plugins.json` is updated and the plugin builds and loads cleanly in BB.

When updating or removing a plugin:

- After modifying a plugin, run `./install-plugins.sh <name>` to rebuild and reload it in BB.
- When removing a plugin, delete its entry from `plugins.yaml` and run `./install-plugins.sh` to keep `.bb/plugins.json` aligned.

A plugin change is complete only when `plugins.yaml` and `.bb/plugins.json` match the repository's plugins, tests and `bb plugin build` pass, and `./install-plugins.sh` succeeds.

## Deploying

To release a plugin or update its BB marketplace listing, follow [docs/deploying.md](docs/deploying.md). Pushing a release tag publishes publicly, so get the user's approval first.
