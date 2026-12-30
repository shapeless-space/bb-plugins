# Fork from Message

Adds a **Fork from this message** button to the messages in a BB thread. It opens a new thread with the conversation up to that point. The original thread does not change, and the new one starts with the permission mode, model and reasoning level that the composer shows.

| Message | New thread contains | Composer |
| --- | --- | --- |
| Yours | Everything before the message | The message, ready to edit and resend |
| The agent's | Everything through the end of that turn | Empty |

Your first message has no history to fork, so it opens on the New thread screen instead. If a draft is already there, the message is added below it.

BB has its own **Fork into new thread** in the "…" menu of agent messages. This plugin adds the button to the action row, covers your own messages, and can fork again from history that a fork inherited.

## Limits

- BB forks between turns only. An agent message in the middle of a turn forks at the end of that turn. Messages you sent while the agent was working have no button, and a running turn cannot be forked until it ends.
- The new thread uses the same environment. Files are not restored to an earlier state.
- The provider must support forks. If it can fork only at the end of a session, the button appears on agent messages only and works on the last turn.
- History that a fork inherited still belongs to the thread that produced it. You can fork from it only while that thread exists, is not archived, and still has those messages: editing a message there deletes everything after it. The new thread takes its speed tier from that thread.
- Messages that BB sent together as a group cannot be forked.
- Plugin mentions in your message become plain text. Images added by URL are left out.

## Development

Install from the repository root with `./install-plugins.sh fork-from-message`. Run `npm test`, `npm run typecheck` and `bb plugin build` in this directory.
