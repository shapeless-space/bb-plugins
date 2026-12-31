When an agent finishes, a small bar with a suggested reply appears just above the composer. Send it, switch to another one, or start typing and it goes away. The composer does not move.

## What you get

- Three suggestions per turn by default, based on the latest messages in the thread.
- A short memory per project of what you usually do next, which you can read, edit or clear.
- **Desktop:** `Tab` or a click sends the suggestion. `Shift+Tab` puts it in the composer so you can edit it first. `Alt+]` and `Alt+[` switch suggestions, and `Esc` dismisses them.
- **Phone:** tap to send, or use the arrows to switch.
- **Suggest next message** in the composer's `+` menu, for when you want suggestions on demand.
- `bb next-message` commands and a bundled agent skill.

`Tab` sends straight away by default. To make it fill the composer instead, change **Tap / Tab behavior** in the plugin's settings. You can rebind the switch, accept and dismiss shortcuts in **Settings → Keyboard**.

## How it works

After each turn, the plugin reads the recent messages (8 by default) and generates the suggestions in an isolated folder outside your project with tools disabled. For Codex, it runs `codex exec --ephemeral` on the host so suggestion requests never appear in the Codex app's recent chats; for other providers, it runs a short hidden worker thread and deletes it when it finishes.

After 10 replies you typed in a project, the plugin summarizes the habits it has seen several times and saves that summary in BB. Suggestions you accept unchanged do not count. It rebuilds the summary after every 20 new replies, keeping any lines you wrote yourself, and adds it to each suggestion request. Turn off **Learn from past replies** to stop this.

## Cost and requirements

- You need at least one provider already set up in BB, such as Codex or Claude Code. No extra API key is needed.
- Every finished turn in a visible thread makes one extra model request. It counts toward your provider's usage limits or bill, and sends the recent messages and the project's memory to that provider.
- Each memory update makes one more request. It sends up to 80 of your recent replies in that project, with the end of the agent message before each. Links, long paths and strings that look like keys are left out.
- By default the plugin picks a small Codex Luna or Claude Haiku model. **Match current thread** uses the thread's own model, which can cost more.
- To stop automatic requests, turn off **Auto-suggest after turns**.
