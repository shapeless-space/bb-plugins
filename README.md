# bb-plugins

A multi-plugin repository for [BB](https://getbb.app).

## Plugins

The authoritative list of plugins lives in [`plugins.yaml`](./plugins.yaml).

| Plugin | Directory | Description |
| --- | --- | --- |
| `btw` | [`./btw`](./btw) | Fork the current thread into a named side-chat, switch models on the fly, and send a pickup message back to the main thread by name. |
| `move-thread` | [`./move-thread`](./move-thread) | Move conversations between BB projects with multi-stage archive and live post-import verification. |
| `next-message` | [`./next-message`](./next-message) | Generate lightweight, context-aware next-message suggestions above the composer. |

## Install & update all plugins

```sh
./install-plugins.sh
```

Options:

- `./install-plugins.sh --dry-run` — preview planned actions without changing files or BB state
- `./install-plugins.sh --skip-npm` — skip `npm install` in each plugin directory
- `./install-plugins.sh btw move-thread` — install or update specific plugins only

The script reads [`plugins.yaml`](./plugins.yaml), keeps [`.bb/plugins.json`](./.bb/plugins.json) in sync, installs any unlisted plugins into BB, and rebuilds + reloads already-installed ones.
