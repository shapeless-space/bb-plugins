Fork from Message adds a **Fork from this message** button to the messages in a thread. It opens a new thread with the conversation up to that point and leaves the original alone.

- **Your messages:** the new thread contains everything before the message, and the message itself waits in the composer. Edit it and send it to try a different direction.
- **Agent messages:** the new thread contains everything through the end of that turn.
- **Forks of forks:** you can fork again from history that a fork inherited, while the original thread still has those messages and is not archived.

Creating a fork sends nothing to the model. Usage starts when you send a message in the new thread.

## Limits

BB forks between turns, so messages you sent while the agent was working have no button. The new thread uses the same environment, and files are not restored to an earlier state. The agent provider must support forks.
