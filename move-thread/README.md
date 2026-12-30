# bb-plugin-move-thread

Move conversations between BB projects safely using BB's sanctioned `experimental_export` / `experimental_import` APIs and a 3-gate verification layer.

## Verification gates

Every move passes three gates before modifying the source thread:

1. **Pre-move**: validates source liveness, visibility, settled status, zero queued messages / background tasks / unarchived children, distinct destination project, and side-chat / thread-storage safety when deleting.
2. **Archive integrity**: re-parses the serialized `.jsonl.zst` archive from bytes, validating `BBHSEEK1` seek table, zstd frames, SHA-256 checksums, SHA-256 event and attachment content digests, disjoint rewritten primary keys, and provider session ownership transfer.
3. **Post-import**: reads the imported thread, its latest event, and the original thread back from BB to confirm project placement, environment, title, provider, row count, sequence match, and that the original stayed unchanged during the move before archiving or deleting it.

If import or verification fails, BB removes the unused copy so the original can continue. A copy with new activity or queued messages is kept. If bb stops before gate 3 passes, a check every 10 minutes removes the leftover copy once it is at least 10 minutes old. It keeps the copy if you have used it, or if the original is archived or deleted.

## Things to know

- **The thread ID changes.** Old links open the archived original.
- **The agent session moves.** BB resumes a session only for the thread with the oldest `thread/identity` event, and refuses on a tie. The copy's identity events are dated 1 ms earlier, so the copy owns the session and the original cannot continue it. This relies on BB behaviour that is not a documented API.
- **BB must confirm session release.** After verification, the plugin checks the original is settled, releases its runtime and checks again before archiving or deleting it. If release fails, the move stops and the plugin removes the unused copy. A copy with new activity is preserved. For older moves that report “already has an active writer”, check the archived original is idle with no queued or background work, run `bb thread stop <original-thread-id>`, then click **Resend** in the moved thread. Use `bb move-thread history` to find the original ID.
- **The working folder stays the same**, because agent sessions depend on it. The thread uses the target project's environment for that folder if there is one, and otherwise keeps its current environment.
- **Not moved:** side chats, thread storage files and automations stay with the original. A link to a parent thread is dropped.

## Development

```sh
npm install
npm run typecheck
npm test
bb plugin build
bb plugin install .
```
