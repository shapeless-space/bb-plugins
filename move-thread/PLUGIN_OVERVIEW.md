Move an existing BB conversation into another project without losing its message history, attachments, or resumable agent session. Every move passes three verification gates before touching the original thread.

## What you get

- A **Move to project** submenu in every thread's actions menu (and right-click menu) listing all projects including Personal.
- A **Move thread to another project…** dialog (via the menu or command palette) with destination picker, original-thread disposition (`archive` or `delete`), and a **Verify (dry run)** check.
- A **Recent verified moves** audit log on the plugin's Settings page.
- `bb move-thread move`, `bb move-thread projects`, and `bb move-thread history` CLI commands plus a bundled agent skill.

## How it works

The plugin uses BB's native thread archive APIs (`experimental_export` and `experimental_import`)—never modifying BB's database directly. Each move verifies:

1. **Pre-move gate**: source thread is visible, settled (idle/error), has no queued messages, running background tasks, or unarchived children, destination project differs, and side chats / thread storage are protected when deleting.
2. **Archive integrity gate**: the rewritten `.jsonl.zst` archive is re-parsed from scratch, verifying zstd decompression, SHA-256 frame checksums, byte-for-byte event and attachment content digests, disjoint primary keys, and provider session ownership transfer.
3. **Post-import gate**: the newly imported thread and the original thread are read back from BB to confirm project, environment, provider, title, event count, latest sequence, and that the original did not change mid-move before archiving or deleting it.

After verification, Move Thread asks BB to release the original agent session before archiving or deleting the original. If BB cannot confirm release, the move stops. The plugin keeps copies with new activity or queued messages.

Move Thread is free and requires no separate account.
