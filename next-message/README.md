# Next Message (BB Plugin)

Generate lightweight, context-aware next-message suggestions above BB's thread composer—just like T3's next-message flow—so you can tap or click to send.

**Reuses your existing BB providers and harnesses** (Claude Code, Codex, Antigravity, Pi, etc.) with zero extra API keys.

## Features

- **Reuses existing BB harnesses**: Runs a fast, tool-free ephemeral turn on any BB provider and lightweight model you already have configured (e.g. Luna, Haiku, Flash, Mini). Codex runs via `codex exec --ephemeral` in a temp directory so it never clutters the Codex app's recent chats; other providers run a short hidden worker thread in an empty folder outside your project and delete it automatically.
- **Native Provider & Model picker**: Configure the exact provider, model, reasoning level, and service tier right in **Settings → Plugins → Next Message**, or choose **Match current thread**. If you choose nothing, it uses the first available fast Codex Luna or Claude Haiku model.
- **One slim suggestion above the chatbox**: A single pill floats in the gap above the composer. It takes no layout space, so the chatbox never moves when it appears, hides as you type, or is dismissed.
  - **Desktop**: Press **`Tab`** (or click) to accept; **`Shift+Tab`** / **`Shift+click`** toggles between send and fill; **`Alt+]`** / **`Alt+[`** cycles suggestions; **`Esc`** dismisses. Cycling, accepting and dismissing are bb commands you can rebind in **Settings → Keyboard**; `Tab`, `Shift+Tab` and `Esc` are built in.
  - **Phone / Touch**: Tap the pill to accept, `‹` `›` to switch suggestions, or `×` to dismiss.
- **Learns how you reply**: Keeps a short memory per project of what you usually do next, such as asking for a review before you commit. It builds one after 10 replies you typed, then updates it in the background after every 20 new ones, so suggestions never wait. Each update looks at your last 80 replies and saves only habits that several of them show. Lines you write yourself always stay, and suggestions you accept unchanged do not count, so it never learns from its own guesses. Read, edit, update or clear it under **Memory** in the plugin settings, or with `bb next-message memory show|update|clear`. Turn off **Learn from past replies** to stop it.
- **Stays out of your way**: Automatically disappears the instant you type or while the agent is running, and clears stale suggestions as soon as a new turn starts.
- **On-demand & keyboard friendly**: Includes a **Suggest next message** entry in the composer `+` menu, **Command Palette** actions (search for `Next Message`), and `bb next-message` CLI commands.

## Install locally

```sh
bb plugin install ./next-message
```

Then open **Settings → Plugins → Next Message** to pick your preferred lightweight provider & model (or configure via CLI):

```sh
bb next-message model claude-code claude-haiku-5-5 --reasoning low
bb next-message model match-thread   # use each thread's own provider
bb next-message model                # show the current choice
```

## Development

```sh
npm run typecheck
npm test
npm run build
```
