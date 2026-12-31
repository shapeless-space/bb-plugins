# bb-plugins

A multi-plugin repository for [BB](https://getbb.app).

## Plugins

The authoritative list of plugins lives in [`plugins.yaml`](./plugins.yaml).

| Plugin | Directory | Description |
| --- | --- | --- |
| `move-thread` | [`./move-thread`](./move-thread) | Move conversations between BB projects with multi-stage archive and live post-import verification. |
| `next-message` | [`./next-message`](./next-message) | Generate lightweight, context-aware next-message suggestions above the composer. |
| `audio-player` | [`./audio-player`](./audio-player) | Play workspace audio inline in BB chat on mobile and desktop. |
| `fork-from-message` | [`./fork-from-message`](./fork-from-message) | Fork a conversation from your messages or agent replies into a new thread. |
| `project-badges` | [`./project-badges`](./project-badges) | Give projects automatic initials or Lucide icons and colour their threads. |
| `thread-inbox` | [`./thread-inbox`](./thread-inbox) | Group threads by status and browse archives from the project picker. |

## Install & update all plugins

```sh
./install-plugins.sh
```

Options:

- `./install-plugins.sh --dry-run` — preview planned actions without changing files or BB state
- `./install-plugins.sh --skip-npm` — skip `npm install` in each plugin directory
- `./install-plugins.sh move-thread next-message` — install or update specific plugins only

The script reads [`plugins.yaml`](./plugins.yaml), keeps [`.bb/plugins.json`](./.bb/plugins.json) in sync, installs any unlisted plugins into BB, and rebuilds + reloads already-installed ones.

## License

[MIT](./LICENSE)
