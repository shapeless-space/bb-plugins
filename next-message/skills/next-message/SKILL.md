---
name: next-message
description: "Inspect, generate, or configure lightweight next-message suggestions shown above BB's thread composer."
---

# Next Message

The `next-message` plugin watches finished turns (`thread.idle`) and reuses your existing BB providers and harnesses (running `codex exec --ephemeral` for Codex so nothing is persisted to the Codex app's recent chats, or spawning an ephemeral hidden worker thread that is automatically deleted for other providers) to render one slim suggestion pill in the gap above the empty thread composer, without shifting the layout—press `Tab` on desktop or tap on mobile to send or fill.

## CLI commands

- `bb next-message get [threadId] [--json]` — Show cached suggestions for a thread (defaults to the current thread).
- `bb next-message generate [threadId] [--json]` — Generate fresh suggestions immediately from the thread's recent turns.
- `bb next-message clear [threadId]` — Clear cached suggestions for a thread.
- `bb next-message memory show [--project <id>] [--json]` — Show what was learned about the user's replies in a project (defaults to the current project).
- `bb next-message memory update [--project <id>]` — Learn from new replies now. A project's first memory needs at least 10 typed replies; later updates need only one new reply. Suggestions the user accepts unchanged do not count. Updates also run by themselves after every 20 new replies.
- `bb next-message memory clear [--project <id>]` — Delete the memory and learn only from replies sent afterwards. A later `memory update` reads the whole history again. Ask the user before clearing.
- `bb next-message model [providerId] [model] [--reasoning <level>] [--tier <tier>]` — Show or set the provider and model. Use `match-thread` as the provider to follow each thread. The provider and model are not `bb plugin config` keys.

## Configuration

Configure in **Settings → Plugins → Next Message** or via `bb plugin config next-message set <key> <value>`:

- `enabled` (`true` | `false`, default `true`) — Auto-generate after each assistant turn.
- `suggestionCount` (`1`–`3`, default `3`) — Number of suggestions to generate.
- `clickBehavior` (`send` | `fill`, default `send`) — Whether clicking the pill sends immediately or fills the composer (Shift+click always toggles the opposite).
- `maxContextMessages` (`2`–`20`, default `8`) — Recent messages included as context.
- `memory` (`true` | `false`, default `true`) — Build and use the memory of how the user replies.
- `customInstructions` (string, optional) — Style guidance for generated suggestions.
